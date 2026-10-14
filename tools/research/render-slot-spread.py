"""Render development-only local-slot curves and existing sampled-frame previews."""
import argparse
import bisect
from functools import lru_cache
from html import escape
import json
import math
import os
from pathlib import Path
import re

import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt
from matplotlib.lines import Line2D
from matplotlib.offsetbox import AnnotationBbox, OffsetImage
import numpy as np
from PIL import Image
from render_policy import authorize_manifest, authorize_results, assert_allowed_path


ALLOWED_CASES = {'1341_raw', 'case1', 'case3', 'case6'}


def host_path(value, relative_to=None):
    text = str(value).replace('\\', '/')
    if os.name == 'nt' and re.match(r'^/mnt/[a-zA-Z]/', text):
        text = text[5].upper() + ':' + text[6:]
    elif os.name != 'nt' and re.match(r'^[A-Za-z]:/', text):
        text = '/mnt/' + text[0].lower() + text[2:]
    path = Path(text)
    return (relative_to / path if not path.is_absolute() and relative_to else path).resolve()


def read_json(path):
    return path.read_text(encoding='utf-8-sig')


def number(value):
    return 'not available' if value is None else format(value, '.6g')


def finite(value):
    return isinstance(value, (int, float)) and math.isfinite(value)


def analysis_variants(case):
    variants = case.get('linkSensitivity')
    if variants is None:
        return [dict(linkMaxDistance=case.get('linkMaxDistance'), analysis=case['analysis'])]
    gates = [variant['linkMaxDistance'] for variant in variants]
    if any(not finite(gate) or gate < 0 for gate in gates) or len(set(gates)) != len(gates):
        raise ValueError('Link sensitivity gates must be unique, finite, and nonnegative')
    if case['unit'] == 'bbox-height' and set(gates) != {0.3, 0.5, 0.8}:
        raise ValueError('The bbox-height sensitivity report requires all three gates: 0.3, 0.5, 0.8')
    return sorted(variants, key=lambda variant: variant['linkMaxDistance'])


def validate_results(results):
    cases = results.get('cases')
    if not isinstance(cases, list):
        raise ValueError('results.cases must be an array')
    ids = [case.get('id') for case in cases]
    if any(case_id not in ALLOWED_CASES for case_id in ids) or len(set(ids)) != len(ids):
        raise ValueError('Only unique 1341_raw/case1/case3/case6 development cases are allowed; no manifests opened')
    for case in cases:
        analysis = case['analysis']
        if case['unit'] not in ('bbox-height', 'stage-width') or analysis['unit'] != case['unit']:
            raise ValueError('Case and analysis units must match')
        if analysis['slotSemantics'] != 'local-motion-not-person-identity':
            raise ValueError('Only non-identity local motion slots are supported')
        if not isinstance(case['expectedPeople'], int) or case['expectedPeople'] < 1:
            raise ValueError('Invalid expectedPeople')
        times = [frame['timestamp'] for frame in case['motionFrames']]
        if any(not finite(time) for time in times) or any(b <= a for a, b in zip(times, times[1:])):
            raise ValueError('Motion timestamps must be finite and strictly increasing')
        for variant in analysis_variants(case):
            candidate = variant['analysis']
            if candidate['unit'] != case['unit'] or candidate['slotSemantics'] != 'local-motion-not-person-identity':
                raise ValueError('Sensitivity analyses must retain the same units and non-identity semantics')
            for series in candidate['series']:
                if not finite(series['windowSeconds']) or series['windowSeconds'] <= 0:
                    raise ValueError('Invalid window duration')
                centers = [window['centerTime'] for window in series['windows']]
                if any(not finite(time) for time in centers) or any(b <= a for a, b in zip(centers, centers[1:])):
                    raise ValueError('Window centers must be finite and strictly increasing')


def load_frames(case, results_directory, policy):
    # Validate every case before this function is called, not after opening pixels.
    if case['id'] not in ALLOWED_CASES:
        raise ValueError('Unknown/sealed case rejected before manifest read')
    path = assert_allowed_path(case['frameManifestPath'], policy, results_directory)
    manifest = json.loads(read_json(path))
    authorize_manifest(case['id'], manifest, path, policy)
    if manifest.get('caseId', case['id']) != case['id']:
        raise ValueError('Manifest case identity mismatch')
    if manifest.get('partition', 'development') != 'development':
        raise ValueError('Sealed frame manifest rejected before image read')
    frames = manifest['frames']
    times = [frame['timestamp'] for frame in frames]
    if not times or any(not finite(time) for time in times) or any(b <= a for a, b in zip(times, times[1:])):
        raise ValueError('Existing sampled-frame timestamps must be finite and strictly increasing')
    return [dict(timestamp=frame['timestamp'], path=host_path(frame['framePath'], path.parent)) for frame in frames]


def nearest_frame(frames, times, requested):
    index = bisect.bisect_left(times, requested)
    if index == len(times):
        index -= 1
    if index > 0 and abs(times[index - 1] - requested) <= abs(times[index] - requested):
        index -= 1
    frame = frames[index]
    return dict(requested=requested, actual=frame['timestamp'], delta=frame['timestamp'] - requested, path=frame['path'])


@lru_cache(maxsize=512)
def thumbnail(path):
    with Image.open(path) as source:
        pixels = source.convert('RGB')
        pixels.thumbnail((400, 225), Image.Resampling.LANCZOS)
        return np.asarray(pixels).copy()


def series_values(windows, slot_id, selected):
    values = []
    for window in windows:
        slot = next((item for item in window['slots'] if item['slotId'] == slot_id), None)
        value = slot['spread'] if slot and slot['selected'] == selected else None
        values.append(value if finite(value) else np.nan)
    return values


def plot_page(case, series, page_start, previews, destination):
    windows = series['windows']
    times = [window['centerTime'] for window in windows]
    slot_ids = sorted({slot['slotId'] for window in windows for slot in window['slots']})
    fig, axes = plt.subplots(6, 1, figsize=(32, 15), sharex=True,
                             gridspec_kw={'height_ratios': [3, 2.1, 1.2, 1.2, 1.7, 1.7]})
    colors = plt.get_cmap('tab20')
    for slot_id in slot_ids:
        axes[0].plot(times, series_values(windows, slot_id, False), color='#9ca4ad', linestyle='--',
                     linewidth=.65, marker='.', markersize=2, alpha=.8)
        values = series_values(windows, slot_id, True)
        axes[0].plot(times, values, color=colors(slot_id % 20), linewidth=.95, marker='.', markersize=2.2)
        visible = [(time, value) for time, value in zip(times, values)
                   if page_start <= time < page_start + 10 and finite(value)]
        if visible:
            x, y = visible[0]
            axes[0].annotate('s%d' % slot_id, (x, y), xytext=(3, 3), textcoords='offset points',
                             fontsize=7, color=colors(slot_id % 20))
    low_support = [(window['centerTime'], slot['spread']) for window in windows for slot in window['slots']
                   if slot['selected'] and not slot.get('qualifiedForSegments', slot.get('enoughSamples', False)) and finite(slot['spread'])]
    axes[0].scatter([point[0] for point in low_support], [point[1] for point in low_support],
                    s=15, marker='x', color='#c27a27', linewidths=.7)
    axes[0].set_ylabel('Per-slot spread\n' + case['unit'])
    axes[0].legend(handles=[Line2D([], [], color='#2868a0', label='Selected slots (colors recycle; slot is NOT identity)'),
                            Line2D([], [], color='#9ca4ad', linestyle='--', label='Extra slots (excluded from window spread)'),
                            Line2D([], [], color='#c27a27', linestyle='none', marker='x', label='Selected but unqualified support (retained)')],
                   loc='upper right', fontsize=9)
    axes[1].plot(times, [window.get('rawSelectedSpread') if finite(window.get('rawSelectedSpread')) else np.nan for window in windows],
                 color='#8b939b', linestyle=':', linewidth=1, label='Raw top-K max (includes low support)')
    axes[1].plot(times, [window['spread'] if finite(window['spread']) else np.nan for window in windows],
                 color='#195b7b', marker='.', markersize=2, linewidth=1.25, label='Qualified top-K max')
    weak = [window for window in windows if window.get('weak', False)]
    ineligible = [window for window in windows if not window['eligibleForSegments']]
    weak_values = [window for window in weak if finite(window['spread'])]
    rejected_values = [window for window in ineligible if finite(window.get('rawSelectedSpread'))]
    axes[1].scatter([window['centerTime'] for window in weak_values], [window['spread'] for window in weak_values],
                    s=18, facecolors='none', edgecolors='#d89225', linewidths=.8, label='WEAK: eligible, incomplete K/full coverage')
    axes[1].scatter([window['centerTime'] for window in rejected_values], [window['rawSelectedSpread'] for window in rejected_values],
                    s=16, marker='x', color='#b84444', label='Ineligible (shown at raw spread)')
    for group, color in [(weak, '#d89225'), (ineligible, '#b84444')]:
        axes[1].scatter([window['centerTime'] for window in group], [.98] * len(group),
                        transform=axes[1].get_xaxis_transform(), marker='|', s=30, color=color)
    axes[1].set_ylabel('Window spread\nmax(qualified top-K)\n' + case['unit'])
    axes[1].text(0, 1.015, 'Support ticks also show null-spread windows; weak is NOT ground truth',
                 transform=axes[1].transAxes, fontsize=8, color='#775f39')
    axes[1].legend(loc='upper right', fontsize=9)
    axes[2].step(times, [window['extraSlotCount'] for window in windows], where='mid', color='#775897', linewidth=1)
    axes[2].set_ylabel('Extra slot count\n(per window)')
    motion = case['motionFrames']
    axes[3].step([frame['timestamp'] for frame in motion], [len(frame['points']) for frame in motion],
                 where='mid', color='#357a63', linewidth=1.1)
    axes[3].axhline(case['expectedPeople'], color='#b85151', linestyle='--', linewidth=.9,
                    label='Setup K=%d (not verified identities)' % case['expectedPeople'])
    axes[3].set_ylabel('Observed count\n(after ROI)')
    axes[3].legend(loc='upper right', fontsize=9)
    for ax in axes[:4]:
        ax.grid(alpha=.18)
        ax.set_ylim(bottom=0)
    for row, ax in enumerate(axes[4:]):
        ax.set_ylim(0, 1)
        ax.set_yticks([])
        ax.set_ylabel('Frames at %s s\nnearest existing sample' % ('0, 1, 2, ...' if row == 0 else '0.5, 1.5, ...'), fontsize=9)
        for preview in previews[row::2]:
            target = preview['requested']
            pixels = thumbnail(str(preview['path']))
            ax.add_artist(AnnotationBbox(OffsetImage(pixels, zoom=.4), (target, .52),
                                         frameon=False, annotation_clip=True))
            ax.text(target, .99, 'target %.1f s' % target, ha='center', va='top', fontsize=8)
            ax.text(target, .1, 'actual %.3f | delta %+.3f s' % (preview['actual'], preview['delta']),
                    ha='center', va='top', fontsize=7.5)
        for spine in ax.spines.values():
            spine.set_visible(False)
    axes[-1].set_xlabel('Source time (seconds) - thumbnail centers align with requested time; actual sample time shown below')
    axes[-1].set_xlim(page_start - .5, page_start + 10)
    axes[-1].set_xticks(np.arange(page_start, page_start + 10.1, .5))
    perspective = 'PERSPECTIVE UNCORRECTED / bbox-height normalization' if case['unit'] == 'bbox-height' else 'STAGE-WIDTH COORDINATES / supplied calibration; physical accuracy not independently verified'
    fig.suptitle('%s | link gate=%s | W=%s s | page %.1f-%.1f s | %s\n'
                 'LOCAL MOTION SLOTS, NOT PERSON IDENTITIES | all slots retained; NaN gaps are not joined | no threshold selected | M1 NOT RUN'
                 % (case['id'], number(case.get('linkMaxDistance')), number(series['windowSeconds']), page_start, page_start + 10, perspective), fontsize=13)
    fig.tight_layout(rect=(0, 0, 1, .95), h_pad=1.1)
    fig.savefig(destination, dpi=100, facecolor='white')
    plt.close(fig)
    with Image.open(destination) as output:
        output.verify()


def link(path, label):
    return '<a href="%s">%s</a>' % (escape(path.as_uri(), quote=True), escape(label))


def coverage_export(case, config_hash):
    window_fields = ['centerTime', 'startTime', 'endTime', 'frameCount', 'partialWindow',
                     'qualifiedSlotCount', 'unqualifiedSelectedSlotCount', 'missingSlotCount',
                     'extraSlotCount', 'spread', 'rawSelectedSpread', 'eligibleForSegments', 'weak']
    slot_fields = ['slotId', 'selected', 'sampleCount', 'coverage', 'enoughSamples', 'qualifiedForSegments']
    variants = []
    for variant in analysis_variants(case):
        analysis = variant['analysis']
        series = []
        for original in analysis['series']:
            windows = []
            for window in original['windows']:
                row = {key: window.get(key) for key in window_fields}
                row['slots'] = [{key: slot.get(key) for key in slot_fields} for slot in window['slots']]
                windows.append(row)
            series.append(dict(windowSeconds=original['windowSeconds'], windows=windows,
                               eligibleQuantiles=original.get('eligibleQuantiles'), quantiles=original['quantiles']))
        variants.append(dict(linkMaxDistance=variant['linkMaxDistance'], series=series,
                             segmentScans=analysis['segmentScans']))
    return dict(schema='choreo-local-slot-coverage-v1', caseId=case['id'], unit=case['unit'],
                configSHA256=config_hash, baseLinkMaxDistance=case.get('linkMaxDistance'),
                slotSemantics='local-motion-not-person-identity',
                coverageDefinition='sampleCount/frameCount; segment coverage includes absent windows as zero',
                rawSHA256=case.get('rawSHA256'), setupSHA256=case.get('setupSHA256'), linkSensitivity=variants)


def analysis_tables(case):
    variants = analysis_variants(case)
    body = ['<h3>全部关联门限的支持状态对照</h3><p>link gate 是局部连接距离敏感性，不是已选最佳参数。主图仅展示基准 gate=%s；以下所有 gate 使用各自的完整分析，没有把不同 gate 的 slotId 当作同一人。</p>'
            % number(case.get('linkMaxDistance'))]
    body.append('<table><thead><tr><th>link gate</th><th>W / 秒</th><th>全部窗口</th><th>eligible</th><th>其中 weak</th><th>ineligible</th><th>含低支持 selected 的窗口</th></tr></thead><tbody>')
    for variant in variants:
        for series in variant['analysis']['series']:
            windows = series['windows']
            values = [variant['linkMaxDistance'], series['windowSeconds'], len(windows),
                      sum(window['eligibleForSegments'] for window in windows),
                      sum(window.get('weak', False) for window in windows),
                      sum(not window['eligibleForSegments'] for window in windows),
                      sum(window.get('unqualifiedSelectedSlotCount', 0) > 0 for window in windows)]
            body.append('<tr>' + ''.join('<td>%s</td>' % number(value) for value in values) + '</tr>')
    body.append('</tbody></table>')
    for scope, title in [('eligibleQuantiles', '主要分位数：完整且可进入 segment 扫描的窗口'),
                         ('quantiles', '对照分位数：全部有限 window spread（含不能计段的窗口）')]:
        body.append('<h3>%s</h3><p>每 link gate / W / T_min 全部列示；数值是 qualified top-K max 的分位数，不是 rawSelectedSpread。T_min 只改变段筛选，因此同一 gate/W 的分位数重复列示；没有平均值，没有选择门限。</p>' % title)
        body.append('<table><thead><tr><th>link gate</th><th>W / 秒</th><th>T_min / 秒</th><th>p50</th><th>p80</th><th>p95</th><th>有限窗口数</th></tr></thead><tbody>')
        for variant in variants:
            analysis = variant['analysis']
            for series in analysis['series']:
                durations = sorted({scan['minimumDurationSeconds'] for scan in analysis['segmentScans']
                                    if scan['windowSeconds'] == series['windowSeconds']})
                quantiles = series.get(scope) or dict(p50=None, p80=None, p95=None, finiteWindowCount=0)
                for duration in durations or [None]:
                    values = [variant['linkMaxDistance'], series['windowSeconds'], duration,
                              quantiles['p50'], quantiles['p80'], quantiles['p95'], quantiles['finiteWindowCount']]
                    body.append('<tr>' + ''.join('<td>%s</td>' % number(value) for value in values) + '</tr>')
        body.append('</tbody></table>')
    body.append('<h3>全部 gate / W / T_min / threshold 的完整稳定区间列表</h3><p>下列起止为窗口中心时间，duration 为末中心减首中心；不是把 W 支持区间扩展后的静止真值。weak 表示段内存在缺人或不完整覆盖窗口；non-weak 也不是身份或真值验收。每槽位 coverage（含未出现窗口计 0）见本 case 的 coverage JSON，所有区间均保留。</p>')
    for variant in variants:
        gate, analysis = variant['linkMaxDistance'], variant['analysis']
        body.append('<details open><summary><strong>link gate=%s %s · %d 组扫描</strong></summary>'
                    % (number(gate), escape(case['unit']), len(analysis['segmentScans'])))
        for scan in sorted(analysis['segmentScans'], key=lambda row: (row['windowSeconds'], row['minimumDurationSeconds'], row['threshold'])):
            weak_count = sum(segment.get('weak', False) for segment in scan['segments'])
            body.append('<details><summary>gate=%s · W=%s · T_min=%s · threshold=%s %s · %d segments / %d weak</summary>'
                        % (number(gate), number(scan['windowSeconds']), number(scan['minimumDurationSeconds']),
                           number(scan['threshold']), escape(case['unit']), len(scan['segments']), weak_count))
            if scan['segments']:
                body.append('<ol>')
                for segment in scan['segments']:
                    state = '<strong class="weak">WEAK</strong>' if segment.get('weak', False) else 'non-weak'
                    body.append('<li>%s–%s 秒；duration=%s 秒；windowCount=%d；%s；weakWindowCount=%s；minimumQualifiedSlotCount=%s</li>'
                                % (number(segment['startCenterTime']), number(segment['endCenterTime']),
                                   number(segment['durationSeconds']), segment['windowCount'], state,
                                   number(segment.get('weakWindowCount')), number(segment.get('minimumQualifiedSlotCount'))))
                body.append('</ol>')
            else:
                body.append('<p>0 个区间。</p>')
            body.append('</details>')
        body.append('</details>')
    return '\n'.join(body)


def gallery_case(case, pages, previews, results_directory):
    analysis = case['analysis']
    body = ['<section id="%s"><h2>%s</h2>' % (case['id'], case['id'])]
    perspective = '透视未校正；按 bbox 高度归一化' if case['unit'] == 'bbox-height' else '采用输入舞台标定；物理精度未独立验证'
    body.append('<p>单位：<strong>%s</strong>；%s。K=%s；槽位是局部运动连接，不是舞者身份。在场人数曲线是 ROI 后观测点数，并非人工确认人数。</p>'
                % (escape(case['unit']), perspective, case['expectedPeople']))
    setup_link = link(host_path(case['setupPath'], results_directory), 'setup') if case.get('setupPath') else 'setup 未提供'
    body.append('<p>输入：%s · %s · %s</p>' % (
        link(host_path(case['rawPath'], results_directory), '原观测数据'),
        setup_link,
        link(host_path(case['frameManifestPath'], results_directory), '既存抽帧 manifest')))
    body.append('<p class="small">raw SHA-256: <code>%s</code><br>setup SHA-256: <code>%s</code></p>'
                % (escape(case.get('rawSHA256') or '未提供'), escape(case.get('setupSHA256') or '未提供')))
    body.append('<p><a href="%s-slot-coverage.json">全部 gate 的逐窗口 / 逐槽位 coverage 与完整 segment coverage JSON</a>（只导出已给分析；没有读取或推断 GT。）</p>' % case['id'])
    if case.get('oldComparisonPath'):
        body.append('<p>%s（保留原文件，旧 Hausdorff / unordered-set 单位不与新曲线混轴。）</p>'
                    % link(host_path(case['oldComparisonPath'], results_directory), '旧 unordered-set Hausdorff 对照'))
    scan_count = sum(len(variant['analysis']['segmentScans']) for variant in analysis_variants(case))
    body.append('<details><summary><strong>展开全部 %d 组扫描：支持状态、eligible / 全有限分位数与完整稳定区间</strong></summary>%s</details>'
                % (scan_count, analysis_tables(case)))
    body.append('<h3>基准 gate=%s 的每 W / 每 10 秒图页</h3><p>彩色实线保留原始 selected 槽位曲线，低支持 selected 另标橙叉；extra 为灰虚线。window spread 蓝线只取合格 top-K max，灰点线保留 raw top-K max；橙空心圈为 weak eligible，红叉为 ineligible。顶部橙/红支持刻度也覆盖 spread 空值窗口，空值不连线。weak 可参与敏感性段扫描，但不是正式正确队形。</p>' % number(case.get('linkMaxDistance')))
    for page in pages:
        file_name = page['path'].name
        body.append('<figure><figcaption>W=%s 秒 · %.1f–%.1f 秒 · <a href="%s">打开原尺寸 PNG</a></figcaption><a href="%s"><img loading="lazy" src="%s" alt="%s W=%s 本地槽位 spread 与真实帧缩略图"></a></figure>'
                    % (number(page['window']), page['start'], page['start'] + 10, file_name, file_name, file_name, case['id'], number(page['window'])))
    slot_ids = sorted({slot['slotId'] for series in analysis['series'] for window in series['windows'] for slot in window['slots']})
    body.append('<details><summary>图中保留的全部 %d 个 slotId</summary><p>%s</p></details>'
                % (len(slot_ids), ', '.join(str(slot_id) for slot_id in slot_ids)))
    body.append('<details><summary>全部 0.5 秒缩略图取样映射及原图链接（%d 条）</summary><table><thead><tr><th>请求 / 秒</th><th>实际 / 秒</th><th>偏差 / 秒</th><th>来源</th></tr></thead><tbody>' % len(previews))
    for preview in previews:
        body.append('<tr><td>%.1f</td><td>%.6f</td><td>%+.6f</td><td>%s</td></tr>'
                    % (preview['requested'], preview['actual'], preview['delta'], link(preview['path'], '原抽样帧')))
    body.append('</tbody></table></details></section>')
    return '\n'.join(body)


def render_results(results_path, output, gallery_only=False):
    results = json.loads(read_json(results_path))
    validate_results(results)
    policy = authorize_results(results, results_path)
    output.mkdir(parents=True, exist_ok=True)
    sections, image_count, preview_count, scan_count, coverage_paths = [], 0, 0, 0, []
    for case in results['cases']:
        if case.get('oldComparisonPath') and not host_path(case['oldComparisonPath'], results_path.parent).is_file():
            raise ValueError('Old comparison link does not resolve to an existing file: ' + case['id'])
        coverage_path = output / (case['id'] + '-slot-coverage.json')
        if gallery_only:
            if not coverage_path.is_file():
                raise ValueError('Gallery-only mode requires existing coverage JSON')
        else:
            coverage = coverage_export(case, results.get('configSHA256'))
            coverage_path.write_text(json.dumps(coverage, ensure_ascii=False, separators=(',', ':'), allow_nan=False) + '\n', encoding='utf-8')
            if json.loads(read_json(coverage_path)) != coverage:
                raise ValueError('Coverage JSON read-back mismatch')
        coverage_paths.append(str(coverage_path.resolve()))
        frames = load_frames(case, results_path.parent, policy)
        sample_times = [frame['timestamp'] for frame in frames]
        last_time = max(sample_times[-1], max((frame['timestamp'] for frame in case['motionFrames']), default=0))
        previews = [nearest_frame(frames, sample_times, index / 2) for index in range(math.floor(last_time * 2 + 1e-9) + 1)]
        pages = []
        for series in case['analysis']['series']:
            for page in range(max(1, math.floor(last_time / 10) + 1)):
                start = page * 10
                subset = [preview for preview in previews if start <= preview['requested'] < start + 10]
                path = output / ('%s-W%s-page%02d.png' % (case['id'], number(series['windowSeconds']).replace('.', 'p'), page + 1))
                if gallery_only:
                    if not path.is_file():
                        raise ValueError('Gallery-only mode requires existing PNG: ' + str(path))
                else:
                    plot_page(case, series, start, subset, path)
                pages.append(dict(path=path, window=series['windowSeconds'], start=start))
        sections.append(gallery_case(case, pages, previews, results_path.parent))
        image_count += len(pages)
        preview_count += len(previews)
        scan_count += sum(len(variant['analysis']['segmentScans']) for variant in analysis_variants(case))
    html = '''<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Local slot spread · 开发集图集</title>
<style>body{font:15px/1.65 system-ui,"Microsoft YaHei",sans-serif;color:#1b3343;background:#eef2f5;margin:0}main{max-width:1500px;margin:24px auto;padding:0 20px}header,section{background:white;padding:24px;margin-bottom:20px;border:1px solid #ccd8df;border-radius:8px}h1{font-size:28px}h2{font-size:24px}h3{margin-top:28px}a{color:#165d83}p{overflow-wrap:anywhere}.small{font-size:12px;color:#526d7e}table{border-collapse:collapse;width:100%;font-variant-numeric:tabular-nums}th,td{text-align:left;border:1px solid #d8e0e6;padding:7px 12px}th{background:#edf3f6}details{padding:9px 0}summary{cursor:pointer}figure{margin:18px 0}figure img{width:100%;height:auto;border:1px solid #d1dbe1}figcaption{font-weight:600;margin-bottom:6px}li{overflow-wrap:anywhere}</style></head><body><main><header><h1>局部运动槽位 spread · 开发集离线图集</h1>
<p>仅四开发视频；slot 不是舞者身份。未选择稳定门限、未计算 M1、未进行 iPhone 验收。缩略图每 0.5 秒请求一次，使用最近既存观测帧；显示真实 timestamp 与偏差，不伪装精确 0.5 秒解码。上下两行缩略图分别落在整数秒与半秒，中心与曲线时间轴对齐。</p>
<p>PNG 在本目录可离线查看，仅绘制输入的基准 gate；表格与 coverage JSON 覆盖全部关联门限。主要分位数限 eligible 窗口，全有限窗口另列对照；weak 与 ineligible 不隐藏。原数据、旧对照、原抽样帧的链接依赖原工作区保留。曲线不连接空值；未观测到的人不补点。</p><p class="small">config SHA-256: <code>CONFIG_HASH</code></p><nav>NAVIGATION</nav></header>SECTIONS</main></body></html>'''
    html = html.replace('CONFIG_HASH', escape(str(results.get('configSHA256', 'not supplied'))))
    html = html.replace('NAVIGATION', ' · '.join('<a href="#%s">%s</a>' % (case['id'], case['id']) for case in results['cases']))
    html = html.replace('SECTIONS', '\n'.join(sections))
    gallery = output / 'gallery.html'
    gallery.write_text(html, encoding='utf-8')
    if gallery.read_text(encoding='utf-8') != html:
        raise ValueError('Gallery read-back mismatch')
    return dict(cases=len(results['cases']), pngCount=image_count, thumbnailMappings=preview_count,
                segmentScans=scan_count, coverageJSONCount=len(coverage_paths), coverageJSONPaths=coverage_paths,
                galleryOnly=gallery_only, gallery=str(gallery.resolve()), output=str(output.resolve()))


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--results', type=Path, required=True)
    parser.add_argument('--out', type=Path, required=True)
    parser.add_argument('--gallery-only', action='store_true', help='Rebuild HTML using existing PNG/coverage outputs; do not redraw')
    args = parser.parse_args()
    print(json.dumps(render_results(args.results.resolve(), args.out.resolve(), args.gallery_only)), flush=True)


if __name__ == '__main__':
    main()
