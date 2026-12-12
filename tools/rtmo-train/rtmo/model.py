# Copyright (c) OpenMMLab. All rights reserved.
# Licensed under the Apache License, Version 2.0 (see LICENSES/APACHE-2.0-MMPose.txt).
#
# Modified from MMPose 1.3.2, MMCV 2.1.0, and MMDet 3.3.0 into standalone pure PyTorch
# without OpenMMLab runtime dependencies, with Core ML-friendly attention and tensor ops.
"""Standalone pure PyTorch implementation of RTMO (l / m)."""

from __future__ import annotations

import math
from typing import Dict, List, Literal, Optional, Sequence, Tuple

import torch
import torch.nn as nn
import torch.nn.functional as F
from torch import Tensor

EPS = 1e-8


class ConvModule(nn.Module):
    """Conv2d + optional BatchNorm2d + optional SiLU activation.

    Adapted from ``mmcv.cnn.ConvModule`` (MMCV 2.1.0) preserving exact
    ``conv`` / ``bn`` submodule naming for direct checkpoint compatibility.
    """

    def __init__(
        self,
        in_channels: int,
        out_channels: int,
        kernel_size: int,
        stride: int = 1,
        padding: int = 0,
        dilation: int = 1,
        groups: int = 1,
        bias: str | bool = "auto",
        with_norm: bool = True,
        bn_momentum: float = 0.1,
        bn_eps: float = 1e-5,
        act: Optional[str] = "silu",
    ) -> None:
        super().__init__()
        self.with_norm = with_norm
        if bias == "auto":
            use_bias = not with_norm
        else:
            use_bias = bool(bias)

        self.conv = nn.Conv2d(
            in_channels,
            out_channels,
            kernel_size=kernel_size,
            stride=stride,
            padding=padding,
            dilation=dilation,
            groups=groups,
            bias=use_bias,
        )
        if with_norm:
            self.bn: Optional[nn.BatchNorm2d] = nn.BatchNorm2d(
                out_channels, eps=bn_eps, momentum=bn_momentum
            )
        else:
            self.bn = None

        if act is None:
            self.activate: Optional[nn.Module] = None
        elif act.lower() in ("silu", "swish"):
            self.activate = nn.SiLU(inplace=True)
        elif act.lower() == "relu":
            self.activate = nn.ReLU(inplace=True)
        else:
            raise ValueError(f"Unsupported activation: {act}")

    def forward(self, x: Tensor) -> Tensor:
        x = self.conv(x)
        if self.bn is not None:
            x = self.bn(x)
        if self.activate is not None:
            x = self.activate(x)
        return x


class Scale(nn.Module):
    """Learnable scalar multiplier matching ``mmcv.cnn.Scale``."""

    def __init__(self, scale: float = 1.0) -> None:
        super().__init__()
        self.scale = nn.Parameter(torch.tensor(scale, dtype=torch.float32))

    def forward(self, x: Tensor) -> Tensor:
        return x * self.scale


class Focus(nn.Module):
    """Focus width and height information into channel space.

    Adapted from ``mmpose.models.backbones.csp_darknet.Focus``.
    """

    def __init__(
        self,
        in_channels: int,
        out_channels: int,
        kernel_size: int = 3,
        stride: int = 1,
        bn_momentum: float = 0.03,
        bn_eps: float = 0.001,
    ) -> None:
        super().__init__()
        self.conv = ConvModule(
            in_channels * 4,
            out_channels,
            kernel_size=kernel_size,
            stride=stride,
            padding=(kernel_size - 1) // 2,
            bn_momentum=bn_momentum,
            bn_eps=bn_eps,
            act="silu",
        )

    def forward(self, x: Tensor) -> Tensor:
        patch_top_left = x[..., ::2, ::2]
        patch_top_right = x[..., ::2, 1::2]
        patch_bot_left = x[..., 1::2, ::2]
        patch_bot_right = x[..., 1::2, 1::2]
        x = torch.cat(
            (patch_top_left, patch_bot_left, patch_top_right, patch_bot_right),
            dim=1,
        )
        return self.conv(x)


class SPPBottleneck(nn.Module):
    """Spatial pyramid pooling layer used in CSPDarknet stage 4.

    Adapted from ``mmpose.models.backbones.csp_darknet.SPPBottleneck``.
    """

    def __init__(
        self,
        in_channels: int,
        out_channels: int,
        kernel_sizes: Sequence[int] = (5, 9, 13),
        bn_momentum: float = 0.03,
        bn_eps: float = 0.001,
    ) -> None:
        super().__init__()
        mid_channels = in_channels // 2
        self.conv1 = ConvModule(
            in_channels,
            mid_channels,
            kernel_size=1,
            stride=1,
            bn_momentum=bn_momentum,
            bn_eps=bn_eps,
            act="silu",
        )
        self.poolings = nn.ModuleList(
            [
                nn.MaxPool2d(kernel_size=ks, stride=1, padding=ks // 2)
                for ks in kernel_sizes
            ]
        )
        conv2_channels = mid_channels * (len(kernel_sizes) + 1)
        self.conv2 = ConvModule(
            conv2_channels,
            out_channels,
            kernel_size=1,
            stride=1,
            bn_momentum=bn_momentum,
            bn_eps=bn_eps,
            act="silu",
        )

    def forward(self, x: Tensor) -> Tensor:
        x = self.conv1(x)
        x = torch.cat([x] + [pooling(x) for pooling in self.poolings], dim=1)
        x = self.conv2(x)
        return x


class DarknetBottleneck(nn.Module):
    """Basic bottleneck block used in CSPDarknet.

    Adapted from ``mmpose.models.utils.csp_layer.DarknetBottleneck``.
    """

    def __init__(
        self,
        in_channels: int,
        out_channels: int,
        expansion: float = 0.5,
        add_identity: bool = True,
        bn_momentum: float = 0.03,
        bn_eps: float = 0.001,
    ) -> None:
        super().__init__()
        hidden_channels = int(out_channels * expansion)
        self.conv1 = ConvModule(
            in_channels,
            hidden_channels,
            kernel_size=1,
            stride=1,
            bn_momentum=bn_momentum,
            bn_eps=bn_eps,
            act="silu",
        )
        self.conv2 = ConvModule(
            hidden_channels,
            out_channels,
            kernel_size=3,
            stride=1,
            padding=1,
            bn_momentum=bn_momentum,
            bn_eps=bn_eps,
            act="silu",
        )
        self.add_identity = add_identity and (in_channels == out_channels)

    def forward(self, x: Tensor) -> Tensor:
        out = self.conv2(self.conv1(x))
        if self.add_identity:
            return out + x
        return out


class CSPLayer(nn.Module):
    """Cross Stage Partial layer.

    Adapted from ``mmpose.models.utils.csp_layer.CSPLayer``.
    """

    def __init__(
        self,
        in_channels: int,
        out_channels: int,
        expand_ratio: float = 0.5,
        num_blocks: int = 1,
        add_identity: bool = True,
        bn_momentum: float = 0.03,
        bn_eps: float = 0.001,
    ) -> None:
        super().__init__()
        mid_channels = int(out_channels * expand_ratio)
        self.main_conv = ConvModule(
            in_channels,
            mid_channels,
            kernel_size=1,
            bn_momentum=bn_momentum,
            bn_eps=bn_eps,
            act="silu",
        )
        self.short_conv = ConvModule(
            in_channels,
            mid_channels,
            kernel_size=1,
            bn_momentum=bn_momentum,
            bn_eps=bn_eps,
            act="silu",
        )
        self.final_conv = ConvModule(
            2 * mid_channels,
            out_channels,
            kernel_size=1,
            bn_momentum=bn_momentum,
            bn_eps=bn_eps,
            act="silu",
        )
        self.blocks = nn.Sequential(
            *[
                DarknetBottleneck(
                    mid_channels,
                    mid_channels,
                    expansion=1.0,
                    add_identity=add_identity,
                    bn_momentum=bn_momentum,
                    bn_eps=bn_eps,
                )
                for _ in range(num_blocks)
            ]
        )

    def forward(self, x: Tensor) -> Tensor:
        x_short = self.short_conv(x)
        x_main = self.blocks(self.main_conv(x))
        x_final = torch.cat((x_main, x_short), dim=1)
        return self.final_conv(x_final)


class CSPDarknet(nn.Module):
    """CSP-Darknet P5 backbone used in RTMO.

    Adapted from ``mmpose.models.backbones.csp_darknet.CSPDarknet``.
    """

    # (in_channels, out_channels, num_blocks, add_identity, use_spp)
    P5_ARCH = (
        (64, 128, 3, True, False),
        (128, 256, 9, True, False),
        (256, 512, 9, True, False),
        (512, 1024, 3, False, True),
    )

    def __init__(
        self,
        deepen_factor: float = 1.0,
        widen_factor: float = 1.0,
        out_indices: Sequence[int] = (2, 3, 4),
        spp_kernel_sizes: Sequence[int] = (5, 9, 13),
        bn_momentum: float = 0.03,
        bn_eps: float = 0.001,
    ) -> None:
        super().__init__()
        self.out_indices = tuple(out_indices)
        self.stem = Focus(
            3,
            int(self.P5_ARCH[0][0] * widen_factor),
            kernel_size=3,
            bn_momentum=bn_momentum,
            bn_eps=bn_eps,
        )
        self.layers = ["stem"]

        for i, (in_c, out_c, n_blk, add_id, use_spp) in enumerate(self.P5_ARCH):
            in_ch = int(in_c * widen_factor)
            out_ch = int(out_c * widen_factor)
            num_blocks = max(round(n_blk * deepen_factor), 1)
            stage: List[nn.Module] = [
                ConvModule(
                    in_ch,
                    out_ch,
                    kernel_size=3,
                    stride=2,
                    padding=1,
                    bn_momentum=bn_momentum,
                    bn_eps=bn_eps,
                    act="silu",
                )
            ]
            if use_spp:
                stage.append(
                    SPPBottleneck(
                        out_ch,
                        out_ch,
                        kernel_sizes=spp_kernel_sizes,
                        bn_momentum=bn_momentum,
                        bn_eps=bn_eps,
                    )
                )
            stage.append(
                CSPLayer(
                    out_ch,
                    out_ch,
                    num_blocks=num_blocks,
                    add_identity=add_id,
                    bn_momentum=bn_momentum,
                    bn_eps=bn_eps,
                )
            )
            stage_name = f"stage{i + 1}"
            self.add_module(stage_name, nn.Sequential(*stage))
            self.layers.append(stage_name)

    def forward(self, x: Tensor) -> Tuple[Tensor, ...]:
        outs: List[Tensor] = []
        for i, layer_name in enumerate(self.layers):
            x = getattr(self, layer_name)(x)
            if i in self.out_indices:
                outs.append(x)
        return tuple(outs)


class SinePositionalEncoding(nn.Module):
    """1D / 2D sinusoidal positional encoding.

    Adapted from ``mmpose.models.utils.transformer.SinePositionalEncoding``.
    Computes 2D grid encodings dynamically from feature map spatial size so
    arbitrary multiples of 32 (e.g. 640, 960) are supported without hardcoding
    token counts.
    """

    def __init__(
        self,
        out_channels: int,
        spatial_dim: int = 1,
        temperature: float = 10000.0,
    ) -> None:
        super().__init__()
        if out_channels % 2 != 0:
            raise ValueError(f"out_channels must be even, got {out_channels}")
        self.spatial_dim = spatial_dim
        self.out_channels = out_channels
        self.temperature = float(temperature)

        pos_dim = out_channels // 2
        dim_t = torch.arange(pos_dim, dtype=torch.float32) / pos_dim
        dim_t = self.temperature**dim_t
        self.register_buffer("dim_t", dim_t)

    def encode_1d(self, position: Tensor) -> Tensor:
        freq = position.unsqueeze(-1) / self.dim_t
        return torch.cat((freq.cos(), freq.sin()), dim=-1)

    def encode_2d_grid(self, h: int, w: int) -> Tensor:
        device = self.dim_t.device
        dtype = self.dim_t.dtype
        grid_h, grid_w = torch.meshgrid(
            torch.arange(h, dtype=dtype, device=device),
            torch.arange(w, dtype=dtype, device=device),
            indexing="ij",
        )
        grid_h = grid_h.reshape(-1)
        grid_w = grid_w.reshape(-1)
        freq_h = grid_h.unsqueeze(-1) / self.dim_t
        freq_w = grid_w.unsqueeze(-1) / self.dim_t
        pos_enc_h = torch.cat((freq_h.cos(), freq_h.sin()), dim=-1)
        pos_enc_w = torch.cat((freq_w.cos(), freq_w.sin()), dim=-1)
        # Matches MMPose: stack((h, w), -1).transpose(-1, -2).reshape(1, h*w, -1)
        # which concatenates [cos_h, sin_h, cos_w, sin_w].
        return torch.cat((pos_enc_h, pos_enc_w), dim=-1).unsqueeze(0)


class MultiheadSelfAttention(nn.Module):
    """Hand-written multi-head self-attention with residual connection.

    Replaces ``mmcv.cnn.bricks.transformer.MultiheadAttention`` (which wraps
    ``nn.MultiheadAttention``) so Core ML export never hits the unsupported
    ``_native_multi_head_attention`` op or dynamic-shape ``aten::Int`` ops.
    """

    def __init__(
        self,
        embed_dims: int = 256,
        num_heads: int = 8,
    ) -> None:
        super().__init__()
        if embed_dims % num_heads != 0:
            raise ValueError(
                f"embed_dims ({embed_dims}) must be divisible by num_heads ({num_heads})"
            )
        self.embed_dims = embed_dims
        self.num_heads = num_heads
        self.head_dim = embed_dims // num_heads
        self.scale = self.head_dim**-0.5

        self.q_proj = nn.Linear(embed_dims, embed_dims)
        self.k_proj = nn.Linear(embed_dims, embed_dims)
        self.v_proj = nn.Linear(embed_dims, embed_dims)
        self.out_proj = nn.Linear(embed_dims, embed_dims)

    def forward(self, x: Tensor, pos_enc: Optional[Tensor] = None) -> Tensor:
        q_in = x + pos_enc if pos_enc is not None else x
        k_in = q_in
        v_in = x

        q = self.q_proj(q_in).unflatten(-1, (self.num_heads, self.head_dim)).transpose(1, 2)
        k = self.k_proj(k_in).unflatten(-1, (self.num_heads, self.head_dim)).transpose(1, 2)
        v = self.v_proj(v_in).unflatten(-1, (self.num_heads, self.head_dim)).transpose(1, 2)

        attn = torch.matmul(q, k.transpose(-2, -1)) * self.scale
        attn = F.softmax(attn, dim=-1)
        out = torch.matmul(attn, v).transpose(1, 2).flatten(-2)
        out = self.out_proj(out)
        return x + out


class FFN(nn.Module):
    """Feed-forward network with residual connection matching ``mmcv`` FFN keys."""

    def __init__(
        self,
        embed_dims: int = 256,
        feedforward_channels: int = 1024,
    ) -> None:
        super().__init__()
        self.layers = nn.Sequential(
            nn.Sequential(
                nn.Linear(embed_dims, feedforward_channels),
                nn.GELU(),
                nn.Dropout(0.0),
            ),
            nn.Linear(feedforward_channels, embed_dims),
            nn.Dropout(0.0),
        )

    def forward(self, x: Tensor) -> Tensor:
        return x + self.layers(x)


class TransformerEncoderLayer(nn.Module):
    """Post-LayerNorm DETR-style transformer encoder layer.

    Adapted from ``mmpose.models.utils.transformer.DetrTransformerEncoderLayer``.
    """

    def __init__(
        self,
        embed_dims: int = 256,
        num_heads: int = 8,
        feedforward_channels: int = 1024,
    ) -> None:
        super().__init__()
        self.self_attn = MultiheadSelfAttention(
            embed_dims=embed_dims, num_heads=num_heads
        )
        self.ffn = FFN(
            embed_dims=embed_dims, feedforward_channels=feedforward_channels
        )
        self.norms = nn.ModuleList(
            [nn.LayerNorm(embed_dims), nn.LayerNorm(embed_dims)]
        )

    def forward(self, x: Tensor, pos_enc: Tensor) -> Tensor:
        x = self.norms[0](self.self_attn(x, pos_enc))
        x = self.norms[1](self.ffn(x))
        return x


class TransformerEncoder(nn.Module):
    """Stack of DETR-style transformer encoder layers."""

    def __init__(
        self,
        num_layers: int = 1,
        embed_dims: int = 256,
        num_heads: int = 8,
        feedforward_channels: int = 1024,
    ) -> None:
        super().__init__()
        self.layers = nn.ModuleList(
            [
                TransformerEncoderLayer(
                    embed_dims=embed_dims,
                    num_heads=num_heads,
                    feedforward_channels=feedforward_channels,
                )
                for _ in range(num_layers)
            ]
        )

    def forward(self, x: Tensor, pos_enc: Tensor) -> Tensor:
        for layer in self.layers:
            x = layer(x, pos_enc)
        return x


class RepVGGBlock(nn.Module):
    """RepVGG block (3x3 + BN and 1x1 + BN branches, no identity BN).

    Adapted from ``mmpose.models.utils.reparam_layers.RepVGGBlock`` with
    ``without_branch_norm=True`` as configured in ``HybridEncoder``.
    """

    def __init__(
        self,
        in_channels: int,
        out_channels: int,
        bn_momentum: float = 0.1,
        bn_eps: float = 1e-5,
    ) -> None:
        super().__init__()
        self.branch_3x3 = ConvModule(
            in_channels,
            out_channels,
            kernel_size=3,
            stride=1,
            padding=1,
            bn_momentum=bn_momentum,
            bn_eps=bn_eps,
            act=None,
        )
        self.branch_1x1 = ConvModule(
            in_channels,
            out_channels,
            kernel_size=1,
            stride=1,
            padding=0,
            bn_momentum=bn_momentum,
            bn_eps=bn_eps,
            act=None,
        )
        self.act = nn.SiLU(inplace=True)

    def forward(self, x: Tensor) -> Tensor:
        return self.act(self.branch_3x3(x) + self.branch_1x1(x))


class CSPRepLayer(nn.Module):
    """Cross Stage Partial block with RepVGG bottlenecks.

    Adapted from ``mmpose.models.necks.hybrid_encoder.CSPRepLayer``.
    """

    def __init__(
        self,
        in_channels: int,
        out_channels: int,
        num_blocks: int = 3,
        widen_factor: float = 1.0,
        bn_momentum: float = 0.1,
        bn_eps: float = 1e-5,
    ) -> None:
        super().__init__()
        hidden_channels = int(out_channels * widen_factor)
        self.conv1 = ConvModule(
            in_channels,
            hidden_channels,
            kernel_size=1,
            bn_momentum=bn_momentum,
            bn_eps=bn_eps,
            act="silu",
        )
        self.conv2 = ConvModule(
            in_channels,
            hidden_channels,
            kernel_size=1,
            bn_momentum=bn_momentum,
            bn_eps=bn_eps,
            act="silu",
        )
        self.bottlenecks = nn.Sequential(
            *[
                RepVGGBlock(
                    hidden_channels,
                    hidden_channels,
                    bn_momentum=bn_momentum,
                    bn_eps=bn_eps,
                )
                for _ in range(num_blocks)
            ]
        )
        if hidden_channels != out_channels:
            self.conv3: nn.Module = ConvModule(
                hidden_channels,
                out_channels,
                kernel_size=1,
                bn_momentum=bn_momentum,
                bn_eps=bn_eps,
                act="silu",
            )
        else:
            self.conv3 = nn.Identity()

    def forward(self, x: Tensor) -> Tensor:
        x_1 = self.bottlenecks(self.conv1(x))
        x_2 = self.conv2(x)
        return self.conv3(x_1 + x_2)


class ChannelMapper(nn.Module):
    """1x1 Conv + BN channel mapper without activation.

    Adapted from ``mmdet.models.necks.channel_mapper.ChannelMapper``.
    """

    def __init__(
        self,
        in_channels: Sequence[int],
        out_channels: int,
        kernel_size: int = 1,
        bn_momentum: float = 0.1,
        bn_eps: float = 1e-5,
    ) -> None:
        super().__init__()
        self.convs = nn.ModuleList(
            [
                ConvModule(
                    in_ch,
                    out_channels,
                    kernel_size=kernel_size,
                    padding=(kernel_size - 1) // 2,
                    with_norm=True,
                    bn_momentum=bn_momentum,
                    bn_eps=bn_eps,
                    act=None,
                )
                for in_ch in in_channels
            ]
        )

    def forward(self, inputs: Sequence[Tensor]) -> Tuple[Tensor, ...]:
        return tuple(self.convs[i](inputs[i]) for i in range(len(self.convs)))


class HybridEncoder(nn.Module):
    """RT-DETR style HybridEncoder neck used in RTMO.

    Adapted from ``mmpose.models.necks.hybrid_encoder.HybridEncoder``.
    """

    def __init__(
        self,
        in_channels: Sequence[int],
        deepen_factor: float = 1.0,
        widen_factor: float = 1.0,
        hidden_dim: int = 256,
        num_encoder_layers: int = 1,
        use_encoder_idx: Sequence[int] = (2,),
        pe_temperature: float = 10000.0,
        output_indices: Sequence[int] = (1, 2),
        projector_out_channels: int = 512,
        bn_momentum: float = 0.1,
        bn_eps: float = 1e-5,
    ) -> None:
        super().__init__()
        self.in_channels = list(in_channels)
        self.hidden_dim = hidden_dim
        self.use_encoder_idx = list(use_encoder_idx)
        self.num_encoder_layers = num_encoder_layers
        self.output_indices = list(output_indices)

        self.input_proj = nn.ModuleList(
            [
                ConvModule(
                    in_ch,
                    hidden_dim,
                    kernel_size=1,
                    padding=0,
                    bn_momentum=bn_momentum,
                    bn_eps=bn_eps,
                    act=None,
                )
                for in_ch in self.in_channels
            ]
        )

        self.encoder = nn.ModuleList(
            [
                TransformerEncoder(
                    num_layers=num_encoder_layers,
                    embed_dims=hidden_dim,
                    num_heads=8,
                    feedforward_channels=1024,
                )
                for _ in self.use_encoder_idx
            ]
        )
        self.sincos_pos_enc = SinePositionalEncoding(
            out_channels=hidden_dim // 2,
            spatial_dim=2,
            temperature=pe_temperature,
        )

        num_rep_blocks = round(3 * deepen_factor)
        self.lateral_convs = nn.ModuleList()
        self.fpn_blocks = nn.ModuleList()
        for _ in range(len(self.in_channels) - 1, 0, -1):
            self.lateral_convs.append(
                ConvModule(
                    hidden_dim,
                    hidden_dim,
                    kernel_size=1,
                    stride=1,
                    bn_momentum=bn_momentum,
                    bn_eps=bn_eps,
                    act="silu",
                )
            )
            self.fpn_blocks.append(
                CSPRepLayer(
                    hidden_dim * 2,
                    hidden_dim,
                    num_blocks=num_rep_blocks,
                    widen_factor=widen_factor,
                    bn_momentum=bn_momentum,
                    bn_eps=bn_eps,
                )
            )

        self.downsample_convs = nn.ModuleList()
        self.pan_blocks = nn.ModuleList()
        for _ in range(len(self.in_channels) - 1):
            self.downsample_convs.append(
                ConvModule(
                    hidden_dim,
                    hidden_dim,
                    kernel_size=3,
                    stride=2,
                    padding=1,
                    bn_momentum=bn_momentum,
                    bn_eps=bn_eps,
                    act="silu",
                )
            )
            self.pan_blocks.append(
                CSPRepLayer(
                    hidden_dim * 2,
                    hidden_dim,
                    num_blocks=num_rep_blocks,
                    widen_factor=widen_factor,
                    bn_momentum=bn_momentum,
                    bn_eps=bn_eps,
                )
            )

        self.projector = ChannelMapper(
            in_channels=[hidden_dim] * len(self.output_indices),
            out_channels=projector_out_channels,
            kernel_size=1,
            bn_momentum=bn_momentum,
            bn_eps=bn_eps,
        )

    def forward(self, inputs: Tuple[Tensor, ...]) -> Tuple[Tensor, ...]:
        proj_feats = [
            self.input_proj[i](inputs[i]) for i in range(len(self.in_channels))
        ]

        if self.num_encoder_layers > 0:
            for i, enc_ind in enumerate(self.use_encoder_idx):
                feat = proj_feats[enc_ind]
                h, w = feat.shape[2], feat.shape[3]
                src_flatten = feat.flatten(2).transpose(1, 2)
                pos_enc = self.sincos_pos_enc.encode_2d_grid(h, w).to(
                    dtype=src_flatten.dtype, device=src_flatten.device
                )
                memory = self.encoder[i](src_flatten, pos_enc)
                proj_feats[enc_ind] = memory.transpose(1, 2).reshape_as(feat)

        inner_outs = [proj_feats[-1]]
        num_levels = len(self.in_channels)
        for idx in range(num_levels - 1, 0, -1):
            feat_high = self.lateral_convs[num_levels - 1 - idx](inner_outs[0])
            inner_outs[0] = feat_high
            upsample_feat = F.interpolate(
                feat_high, scale_factor=2.0, mode="nearest"
            )
            feat_low = proj_feats[idx - 1]
            inner_out = self.fpn_blocks[num_levels - 1 - idx](
                torch.cat((upsample_feat, feat_low), dim=1)
            )
            inner_outs.insert(0, inner_out)

        outs = [inner_outs[0]]
        for idx in range(num_levels - 1):
            downsample_feat = self.downsample_convs[idx](outs[-1])
            feat_high = inner_outs[idx + 1]
            out = self.pan_blocks[idx](
                torch.cat((downsample_feat, feat_high), dim=1)
            )
            outs.append(out)

        selected = [outs[i] for i in self.output_indices]
        return self.projector(selected)


class ScaleNorm(nn.Module):
    """ScaleNorm layer matching ``mmpose.models.utils.transformer.ScaleNorm``."""

    def __init__(self, dim: int, eps: float = 1e-5) -> None:
        super().__init__()
        self.scale = dim**-0.5
        self.eps = eps
        self.g = nn.Parameter(torch.ones(1))

    def forward(self, x: Tensor) -> Tensor:
        # 先乘 scale 再求范数（数学上相同）：FP16 下 128 维平方和不会先溢出 65504；
        # 下限至少 1e-4（FP16 最小正规格化数约 6.1e-5，1e-5 在神经引擎上可能被冲成 0）
        norm = torch.linalg.vector_norm(x * self.scale, dim=-1, keepdim=True)
        return x / norm.clamp(min=max(self.eps, 1e-4)) * self.g


class ChannelWiseScale(nn.Module):
    """Learnable per-channel residual scale matching ``ChannelWiseScale``."""

    def __init__(self, dim: int, init_value: float = 1.0) -> None:
        super().__init__()
        self.scale = nn.Parameter(init_value * torch.ones(dim))

    def forward(self, x: Tensor) -> Tensor:
        return x * self.scale


class GAUEncoder(nn.Module):
    """Gated Attention Unit encoder used in DCC.

    Adapted from ``mmpose.models.utils.transformer.GAUEncoder`` with
    ``pos_enc='add'`` and ``act_fn='SiLU'``.
    """

    def __init__(
        self,
        in_token_dims: int = 128,
        out_token_dims: int = 128,
        expansion_factor: int = 2,
        s: int = 128,
        eps: float = 1e-5,
    ) -> None:
        super().__init__()
        self.s = s
        self.e = int(in_token_dims * expansion_factor)
        self.sqrt_s = math.sqrt(s)
        self.o = nn.Linear(self.e, out_token_dims, bias=False)
        self.uv = nn.Linear(in_token_dims, 2 * self.e + self.s, bias=False)
        self.gamma = nn.Parameter(torch.rand((2, self.s)))
        self.beta = nn.Parameter(torch.rand((2, self.s)))
        self.ln = ScaleNorm(in_token_dims, eps=eps)
        self.act_fn = nn.SiLU(inplace=True)
        self.shortcut = in_token_dims == out_token_dims
        if self.shortcut:
            self.res_scale = ChannelWiseScale(in_token_dims)

    def forward(self, x: Tensor, pos_enc: Optional[Tensor] = None) -> Tensor:
        h = self.ln(x)
        uv = self.act_fn(self.uv(h))
        u, v, base = torch.split(uv, [self.e, self.e, self.s], dim=-1)
        q = base * self.gamma[0] + self.beta[0]
        k = base * self.gamma[1] + self.beta[1]
        if pos_enc is not None:
            q = q + pos_enc
            k = k + pos_enc
        qk = torch.matmul(q, k.transpose(-1, -2))
        kernel = torch.square(F.relu(qk / self.sqrt_s))
        out = self.o(u * torch.matmul(kernel, v))
        if self.shortcut:
            return self.res_scale(x) + out
        return out


class RTMOHeadModule(nn.Module):
    """Multi-level classification and pose feature head module.

    Adapted from ``mmpose.models.heads.hybrid_heads.rtmo_head.RTMOHeadModule``.
    Always computes and returns ``out_kpt_reg`` alongside inference branches so
    the training branch is constructed, checkpoint-loaded, and exposed.
    """

    def __init__(
        self,
        num_keypoints: int = 17,
        in_channels: int = 256,
        num_classes: int = 1,
        widen_factor: float = 1.0,
        cls_feat_channels: int = 256,
        stacked_convs: int = 2,
        num_groups: int = 8,
        channels_per_group: int = 36,
        pose_vec_channels: int = 512,
        featmap_strides: Sequence[int] = (16, 32),
        bn_momentum: float = 0.03,
        bn_eps: float = 0.001,
    ) -> None:
        super().__init__()
        self.num_keypoints = num_keypoints
        self.num_classes = num_classes
        self.in_channels = int(in_channels * widen_factor)
        self.cls_feat_channels = int(cls_feat_channels * widen_factor)
        self.stacked_convs = stacked_convs
        self.num_groups = num_groups
        self.channels_per_group = int(channels_per_group * widen_factor)
        self.pose_vec_channels = pose_vec_channels
        self.featmap_strides = tuple(featmap_strides)

        out_chn = self.num_groups * self.channels_per_group

        self.conv_cls = nn.ModuleList()
        self.out_cls = nn.ModuleList()
        self.conv_pose = nn.ModuleList()
        self.out_bbox = nn.ModuleList()
        self.out_kpt_reg = nn.ModuleList()
        self.out_kpt_vis = nn.ModuleList()
        self.out_pose = nn.ModuleList()

        for _ in self.featmap_strides:
            cls_convs = []
            for i in range(self.stacked_convs):
                chn = self.in_channels if i == 0 else self.cls_feat_channels
                cls_convs.append(
                    ConvModule(
                        chn,
                        self.cls_feat_channels,
                        kernel_size=3,
                        stride=1,
                        padding=1,
                        bn_momentum=bn_momentum,
                        bn_eps=bn_eps,
                        act="silu",
                    )
                )
            self.conv_cls.append(nn.Sequential(*cls_convs))
            self.out_cls.append(nn.Conv2d(self.cls_feat_channels, num_classes, 1))

            pose_convs = []
            for i in range(self.stacked_convs * 2):
                chn = self.in_channels if i == 0 else out_chn
                groups = 1 if i == 0 else self.num_groups
                pose_convs.append(
                    ConvModule(
                        chn,
                        out_chn,
                        kernel_size=3,
                        stride=1,
                        padding=1,
                        groups=groups,
                        bn_momentum=bn_momentum,
                        bn_eps=bn_eps,
                        act="silu",
                    )
                )
            self.conv_pose.append(nn.Sequential(*pose_convs))
            self.out_bbox.append(nn.Conv2d(out_chn, 4, 1))
            self.out_kpt_reg.append(nn.Conv2d(out_chn, num_keypoints * 2, 1))
            self.out_kpt_vis.append(nn.Conv2d(out_chn, num_keypoints, 1))
            self.out_pose.append(nn.Conv2d(out_chn, pose_vec_channels, 1))

    def forward(
        self, feats: Tuple[Tensor, ...]
    ) -> Tuple[List[Tensor], List[Tensor], List[Tensor], List[Tensor], List[Tensor]]:
        cls_scores: List[Tensor] = []
        bbox_preds: List[Tensor] = []
        kpt_offsets: List[Tensor] = []
        kpt_vis: List[Tensor] = []
        pose_feats: List[Tensor] = []

        for i in range(len(self.featmap_strides)):
            cls_feat, reg_feat = feats[i].split(self.in_channels, dim=1)
            cls_feat = self.conv_cls[i](cls_feat)
            reg_feat = self.conv_pose[i](reg_feat)

            cls_scores.append(self.out_cls[i](cls_feat))
            bbox_preds.append(self.out_bbox[i](reg_feat))
            kpt_offsets.append(self.out_kpt_reg[i](reg_feat))
            kpt_vis.append(self.out_kpt_vis[i](reg_feat))
            pose_feats.append(self.out_pose[i](reg_feat))

        return cls_scores, bbox_preds, kpt_offsets, kpt_vis, pose_feats


class DCC(nn.Module):
    """Dynamic Coordinate Classifier for RTMO.

    Adapted from ``mmpose.models.heads.hybrid_heads.rtmo_head.DCC``.
    """

    def __init__(
        self,
        in_channels: int,
        num_keypoints: int = 17,
        feat_channels: int = 128,
        num_bins: Tuple[int, int] = (192, 256),
        spe_channels: int = 128,
        spe_temperature: float = 300.0,
    ) -> None:
        super().__init__()
        self.in_channels = in_channels
        self.num_keypoints = num_keypoints
        self.feat_channels = feat_channels
        self.num_bins = num_bins

        self.spe = SinePositionalEncoding(
            out_channels=spe_channels,
            spatial_dim=1,
            temperature=spe_temperature,
        )
        self.gau = GAUEncoder(
            in_token_dims=feat_channels,
            out_token_dims=feat_channels,
            expansion_factor=2,
            s=128,
        )
        self.pos_enc = nn.Parameter(torch.randn(num_keypoints, 128))
        self.pose_to_kpts = nn.Sequential(
            nn.Linear(in_channels, feat_channels * num_keypoints),
            nn.BatchNorm1d(feat_channels * num_keypoints),
        )
        self.x_fc = nn.Linear(spe_channels, feat_channels)
        self.y_fc = nn.Linear(spe_channels, feat_channels)
        self.sigma_fc = nn.Sequential(
            nn.Linear(in_channels, num_keypoints),
            nn.Sigmoid(),
            Scale(0.1),
        )
        self.register_buffer("y_bins", torch.linspace(-0.5, 0.5, num_bins[1]))
        self.register_buffer("x_bins", torch.linspace(-0.5, 0.5, num_bins[0]))

    def _apply_softmax(self, x_hms: Tensor, y_hms: Tensor) -> Tuple[Tensor, Tensor]:
        x_hms = x_hms.clamp(min=-5e4, max=5e4)
        y_hms = y_hms.clamp(min=-5e4, max=5e4)
        pred_x = x_hms - x_hms.max(dim=-1, keepdim=True).values.detach()
        pred_y = y_hms - y_hms.max(dim=-1, keepdim=True).values.detach()
        exp_x = pred_x.exp()
        exp_y = pred_y.exp()
        prob_x = exp_x / (exp_x.sum(dim=-1, keepdim=True) + EPS)
        prob_y = exp_y / (exp_y.sum(dim=-1, keepdim=True) + EPS)
        return prob_x, prob_y

    def _run_pose_to_kpts(self, pose_feats: Tensor) -> Tensor:
        if pose_feats.ndim == 2:
            return self.pose_to_kpts(pose_feats)
        # Support [B, K, C] without dynamic shape ints via flatten/unflatten
        orig_lead = pose_feats.shape[:-1]
        flat = self.pose_to_kpts(pose_feats.reshape(-1, self.in_channels))
        return flat.reshape(*orig_lead, self.num_keypoints * self.feat_channels)

    def decode(
        self,
        pose_vec_rows: Tensor,
        boxes_rows: Tensor,
        grids_rows: Optional[Tensor] = None,
        bbox_padding: float = 1.25,
    ) -> Tensor:
        """Decode selected pose vectors and xyxy boxes to keypoint coordinates.

        Args:
            pose_vec_rows: ``[K, C]`` (or ``[B, K, C]``) pose vectors.
            boxes_rows: ``[K, 4]`` (or ``[B, K, 4]``) decoded xyxy boxes in
                input pixels.
            grids_rows: Optional ``[K, 2]`` (or ``[B, K, 2]``) anchor prior
                centers ``(cx, cy)`` for each selected row. Passing the anchor
                priors from ``raw["priors"]`` matches MMPose / mmdeploy ONNX
                exactly. If omitted, defaults to box centers (zero grid offset).
            bbox_padding: Expansion factor around box width/height (default 1.25).

        Returns:
            Decoded keypoints ``[K, 17, 2]`` (or ``[B, K, 17, 2]``) in input pixels.
        """
        if not torch.jit.is_tracing() and pose_vec_rows.shape[-2] == 0:
            return pose_vec_rows.new_empty(
                (*pose_vec_rows.shape[:-1], self.num_keypoints, 2)
            )

        center = (boxes_rows[..., 2:] + boxes_rows[..., :2]) * 0.5
        scale = (boxes_rows[..., 2:] - boxes_rows[..., :2]) * bbox_padding
        if grids_rows is None:
            grids_rows = center

        kpt_feats = self._run_pose_to_kpts(pose_vec_rows).unflatten(
            -1, (self.num_keypoints, self.feat_channels)
        )
        kpt_feats = self.gau(kpt_feats, pos_enc=self.pos_enc)

        center_rel = center - grids_rows
        x_bins_rel = self.x_bins * scale[..., 0:1] + center_rel[..., 0:1]
        y_bins_rel = self.y_bins * scale[..., 1:2] + center_rel[..., 1:2]

        x_bins_enc = self.x_fc(self.spe.encode_1d(x_bins_rel))
        y_bins_enc = self.y_fc(self.spe.encode_1d(y_bins_rel))

        x_hms = torch.matmul(kpt_feats, x_bins_enc.transpose(-1, -2))
        y_hms = torch.matmul(kpt_feats, y_bins_enc.transpose(-1, -2))
        prob_x, prob_y = self._apply_softmax(x_hms, y_hms)

        x = (prob_x * x_bins_rel.unsqueeze(-2)).sum(dim=-1) + grids_rows[..., 0:1]
        y = (prob_y * y_bins_rel.unsqueeze(-2)).sum(dim=-1) + grids_rows[..., 1:2]
        return torch.stack((x, y), dim=-1)


class RTMOHead(nn.Module):
    """RTMO head combining ``RTMOHeadModule``, prior generation, box decoding, and ``DCC``.

    Adapted from ``mmpose.models.heads.hybrid_heads.rtmo_head.RTMOHead`` and
    ``yoloxpose_head.YOLOXPoseHead``.
    """

    def __init__(
        self,
        num_keypoints: int = 17,
        featmap_strides: Sequence[int] = (16, 32),
        widen_factor: float = 1.0,
        pose_vec_channels: int = 512,
        bbox_padding: float = 1.25,
    ) -> None:
        super().__init__()
        self.num_keypoints = num_keypoints
        self.featmap_strides = tuple(featmap_strides)
        self.bbox_padding = bbox_padding
        self.head_module = RTMOHeadModule(
            num_keypoints=num_keypoints,
            in_channels=256,
            num_classes=1,
            widen_factor=widen_factor,
            cls_feat_channels=256,
            stacked_convs=2,
            num_groups=8,
            channels_per_group=36,
            pose_vec_channels=pose_vec_channels,
            featmap_strides=featmap_strides,
            bn_momentum=0.03,
            bn_eps=0.001,
        )
        self.dcc = DCC(
            in_channels=pose_vec_channels,
            num_keypoints=num_keypoints,
            feat_channels=128,
            num_bins=(192, 256),
            spe_channels=128,
            spe_temperature=300.0,
        )

    @staticmethod
    def _flatten_predictions(preds: Sequence[Tensor]) -> Tensor:
        return torch.cat(
            [p.permute(0, 2, 3, 1).flatten(1, 2) for p in preds], dim=1
        )

    def build_priors_and_strides(
        self,
        featmap_sizes: Sequence[Tuple[int, int]],
        dtype: torch.dtype,
        device: torch.device,
    ) -> Tuple[Tensor, Tensor]:
        """Generate centralized multi-level anchor priors ``(i+0.5)*s - 0.5``."""
        mlvl_priors: List[Tensor] = []
        mlvl_strides: List[Tensor] = []
        for (feat_h, feat_w), stride in zip(featmap_sizes, self.featmap_strides):
            shift_x = (
                torch.arange(feat_w, dtype=dtype, device=device) * float(stride)
                + float(stride - 1) * 0.5
            )
            shift_y = (
                torch.arange(feat_h, dtype=dtype, device=device) * float(stride)
                + float(stride - 1) * 0.5
            )
            yy, xx = torch.meshgrid(shift_y, shift_x, indexing="ij")
            flat_x = xx.reshape(-1)
            flat_y = yy.reshape(-1)
            priors = torch.stack((flat_x, flat_y), dim=-1)
            strides = torch.full_like(flat_x, float(stride))
            mlvl_priors.append(priors)
            mlvl_strides.append(strides)
        return torch.cat(mlvl_priors, dim=0), torch.cat(mlvl_strides, dim=0)

    @staticmethod
    def decode_bbox(
        pred_bboxes: Tensor, priors: Tensor, strides: Tensor
    ) -> Tensor:
        stride_b = strides.unsqueeze(0).unsqueeze(-1)
        priors_b = priors.unsqueeze(0)
        xys = pred_bboxes[..., :2] * stride_b + priors_b
        # 宽高的对数上限 6.5：exp(6.5)·32 ≈ 2.1 万像素，FP16 下不溢出；真实框远小于这个值，不影响结果
        whs = pred_bboxes[..., 2:].clamp(max=6.5).exp() * stride_b
        half_wh = whs * 0.5
        tl = xys - half_wh
        br = xys + half_wh
        return torch.cat((tl, br), dim=-1)

    def decode_kpt_reg(
        self, pred_kpt_offsets: Tensor, priors: Tensor, strides: Tensor
    ) -> Tensor:
        stride_b = strides.unsqueeze(0).unsqueeze(-1).unsqueeze(-1)
        priors_b = priors.unsqueeze(0).unsqueeze(-2)
        offsets = pred_kpt_offsets.unflatten(-1, (self.num_keypoints, 2))
        return offsets * stride_b + priors_b

    def forward(self, feats: Tuple[Tensor, ...]) -> Dict[str, Tensor]:
        cls_scores, bbox_preds, kpt_offsets, kpt_vis, pose_feats = self.head_module(
            feats
        )
        featmap_sizes = [(c.shape[2], c.shape[3]) for c in cls_scores]
        priors, strides = self.build_priors_and_strides(
            featmap_sizes,
            dtype=cls_scores[0].dtype,
            device=cls_scores[0].device,
        )

        flat_cls = self._flatten_predictions(cls_scores).squeeze(-1)
        flat_bbox_raw = self._flatten_predictions(bbox_preds)
        flat_kpt_reg_raw = self._flatten_predictions(kpt_offsets)
        flat_kpt_vis = self._flatten_predictions(kpt_vis)
        flat_pose_vec = self._flatten_predictions(pose_feats)

        flat_bbox = self.decode_bbox(flat_bbox_raw, priors, strides)
        flat_kpt_reg = self.decode_kpt_reg(flat_kpt_reg_raw, priors, strides)

        return {
            "cls": flat_cls,
            "bbox": flat_bbox,
            "bbox_raw": flat_bbox_raw,
            "kpt_vis": flat_kpt_vis,
            "kpt_reg": flat_kpt_reg,
            "kpt_reg_raw": flat_kpt_reg_raw,
            "pose_vec": flat_pose_vec,
            "priors": priors,
            "strides": strides,
        }


class RTMO(nn.Module):
    """Standalone pure PyTorch RTMO model (l / m).

    Input tensor contract:
        ``x`` of shape ``[B, 3, H, W]``, float32, BGR channel order, pixel range
        ``0..255`` (no mean/std normalization). ``H`` and ``W`` must be
        multiples of 32 (e.g. 640 or 960).
    """

    def __init__(
        self,
        size: Literal["l", "m"],
        widen_factor: float,
        deepen_factor: float,
        neck_in_channels: Sequence[int],
        pose_vec_channels: int,
    ) -> None:
        super().__init__()
        self.size = size
        self.backbone = CSPDarknet(
            deepen_factor=deepen_factor,
            widen_factor=widen_factor,
            out_indices=(2, 3, 4),
            spp_kernel_sizes=(5, 9, 13),
            bn_momentum=0.03,
            bn_eps=0.001,
        )
        self.neck = HybridEncoder(
            in_channels=neck_in_channels,
            deepen_factor=deepen_factor,
            widen_factor=widen_factor,
            hidden_dim=256,
            num_encoder_layers=1,
            use_encoder_idx=(2,),
            pe_temperature=10000.0,
            output_indices=(1, 2),
            projector_out_channels=pose_vec_channels,
            bn_momentum=0.1,
            bn_eps=1e-5,
        )
        self.head = RTMOHead(
            num_keypoints=17,
            featmap_strides=(16, 32),
            widen_factor=widen_factor,
            pose_vec_channels=pose_vec_channels,
            bbox_padding=1.25,
        )

    def forward(self, x: Tensor) -> Dict[str, Tensor]:
        if not torch.jit.is_tracing():
            if x.ndim != 4 or x.shape[1] != 3:
                raise ValueError(f"Expected input [B, 3, H, W], got {tuple(x.shape)}")
            if x.shape[2] % 32 != 0 or x.shape[3] % 32 != 0:
                raise ValueError(
                    f"Input H and W must be multiples of 32, got {(x.shape[2], x.shape[3])}"
                )
        feats = self.backbone(x)
        neck_feats = self.neck(feats)
        return self.head(neck_feats)

    def dcc_decode(
        self,
        pose_vec_rows: Tensor,
        boxes_rows: Tensor,
        grids_rows: Optional[Tensor] = None,
    ) -> Tensor:
        """Run DCC keypoint decoding only on the specified rows.

        Args:
            pose_vec_rows: ``[K, C]`` selected pose vectors.
            boxes_rows: ``[K, 4]`` selected decoded xyxy boxes in input pixels.
            grids_rows: Optional ``[K, 2]`` anchor priors corresponding to each
                selected row (pass ``raw["priors"][keep]`` for exact MMPose /
                ONNX parity).

        Returns:
            ``[K, 17, 2]`` decoded keypoint ``(x, y)`` coordinates in input pixels.
        """
        return self.head.dcc.decode(
            pose_vec_rows,
            boxes_rows,
            grids_rows=grids_rows,
            bbox_padding=self.head.bbox_padding,
        )


_RTMO_SPECS = {
    "l": dict(
        widen_factor=1.0,
        deepen_factor=1.0,
        neck_in_channels=(256, 512, 1024),
        pose_vec_channels=512,
    ),
    "m": dict(
        widen_factor=0.75,
        deepen_factor=0.67,
        neck_in_channels=(192, 384, 768),
        pose_vec_channels=384,
    ),
}


def build_rtmo(size: Literal["l", "m"] = "l") -> RTMO:
    """Build a standalone pure PyTorch RTMO model of size ``'l'`` or ``'m'``."""
    if size not in _RTMO_SPECS:
        raise ValueError(f"Unsupported RTMO size {size!r}; expected one of {tuple(_RTMO_SPECS)}")
    return RTMO(size=size, **_RTMO_SPECS[size])
