"""Layout previews of predicted window medians, never identities or ground truth."""
import argparse
import bisect
from html import escape
import json
import math
from pathlib import Path

import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt
from matplotlib.lines import Line2D
from PIL import Image
from render_policy import authorize_results


ALLOWED_CASES = {'1341_raw', 'case1', 'case3', 'case6'}


def finite(value):
    return isinstance(value, (int, float)) and math.isfinite(value)


def validate(results):
    cases = results.get('cases')
    if not isinstance(cases, list):
        raise ValueError('results.cases must be an array')
    ids = [case.get('id') for case in cases]
    if any(case_id not in ALLOWED_CASES for case_id in ids) or len(set(ids)) != len(ids):
        raise ValueError('Only unique development cases 1341_raw/case1/case3/case6 are allowed')
    for case in cases:
        if case['unit'] not in ('bbox-height', 'stage-width') or case['analysis']['unit'] != case['unit']:
            raise ValueError('Coordinate units do not match')
        if case['unit'] == 'stage-width' and not (case.get('setupPath') and case.get('setupSHA256')):
            raise ValueError('Stage-width layouts require supplied calibration provenance')
        if case['analysis']['slotSemantics'] != 'local-motion-not-person-identity':
            raise ValueError('Only local motion slots are supported')
        for series in case['analysis']['series']:
            windows = series['windows']
            times = [window['centerTime'] for window in windows]
            if not times or any(not finite(time) for time in times) or any(b <= a for a, b in zip(times, times[1:])):
                raise ValueError('Finite increasing window-center timestamps are required')
            if not finite(series['windowSeconds']) or series['windowSeconds'] <= 0:
                raise ValueError('Invalid window duration')
            for window in windows:
                for slot in window['slots']:
                    median = slot['medianPosition']
                    if median.get('source') != 'predicted' or not finite(median['x']) or not finite(median['y']):
                        raise ValueError('A finite predicted window median is required; no GT conversion is allowed')
                    if not finite(slot['coverage']) or not 0 <= slot['coverage'] <= 1:
                        raise ValueError('Invalid slot coverage')
                    if slot['qualifiedForSegments'] and not slot['selected']:
                        raise ValueError('A qualified slot must belong to the original top-K selection')


def nearest_window(windows, requested):
    times = [window['centerTime'] for window in windows]
    index = min(bisect.bisect_left(times, requested), len(times) - 1)
    if index > 0 and abs(times[index - 1] - requested) <= abs(times[index] - requested):
        index -= 1
    return windows[index]


def case_limits(case):
    points = [slot['medianPosition'] for series in case['analysis']['series']
              for window in series['windows'] for slot in window['slots']]
    if not points:
        return (0, 1), (0, 1)
    limits = []
    for axis in ['x', 'y']:
        low = min(0, min(point[axis] for point in points))
        high = max(point[axis] for point in points)
        if case['unit'] == 'stage-width' and axis == 'x':
            high = max(1, high)
        pad = max((high - low) * .05, .01 if case['unit'] == 'stage-width' else 1)
        limits.append((low - pad if low < 0 else 0, high + pad))
    return tuple(limits)


def state_text(window):
    states = ['PARTIAL' if window['partialWindow'] else 'full window']
    states.append('WEAK eligible' if window['weak'] else 'eligible' if window['eligibleForSegments'] else 'INELIGIBLE')
    return ' / '.join(states)


def plot_page(case, series, page_start, panels, limits, path):
    fig, axes = plt.subplots(4, 5, figsize=(25, 20))
    colors = plt.get_cmap('tab20')
    for ax, panel in zip(axes.flat, panels):
        requested, window = panel['requested'], panel['window']
        ax.set_facecolor('#fff8e8' if window['weak'] else '#fff0f0' if not window['eligibleForSegments'] else 'white')
        ordered_slots = sorted(window['slots'], key=lambda slot: (slot['medianPosition']['x'], slot['medianPosition']['y'], slot['slotId']))
        for label_index, slot in enumerate(ordered_slots):
            point = slot['medianPosition']
            if slot['qualifiedForSegments']:
                color = colors(slot['slotId'] % 20)
                ax.scatter(point['x'], point['y'], s=48, color=color, zorder=3)
            elif slot['selected']:
                color = '#c6771e'
                ax.scatter(point['x'], point['y'], s=60, color=color, marker='x', linewidths=1.6, zorder=3)
            else:
                color = '#92999f'
                ax.scatter(point['x'], point['y'], s=40, facecolors='none', edgecolors=color, linewidths=1, zorder=2)
            right_edge = point['x'] > limits[0][0] + .78 * (limits[0][1] - limits[0][0])
            ax.annotate('s%d %.0f%%' % (slot['slotId'], slot['coverage'] * 100), (point['x'], point['y']),
                        xytext=(-5 if right_edge else 5, 12 + 13 * (label_index % 6)), textcoords='offset points',
                        fontsize=7.5, color=color, ha='right' if right_edge else 'left', va='bottom',
                        arrowprops=dict(arrowstyle='-', color=color, linewidth=.45, alpha=.65))
        ax.set_xlim(*limits[0])
        ax.set_ylim(limits[1][1], limits[1][0])
        ax.set_aspect('equal', adjustable='box')
        ax.grid(alpha=.17)
        ax.tick_params(labelsize=7)
        coordinate_label = 'image pixels' if case['unit'] == 'bbox-height' else 'stage-width units'
        ax.set_xlabel('x / ' + coordinate_label, fontsize=8)
        ax.set_ylabel('y down / ' + coordinate_label, fontsize=8)
        ax.set_title('target %.1fs | center %.3fs | delta %+.3fs\n%s | qualified %d / K=%d'
                     % (requested, window['centerTime'], window['centerTime'] - requested,
                        state_text(window), window['qualifiedSlotCount'], case['expectedPeople']), fontsize=8.5)
        if not window['slots']:
            ax.text(.5, .5, 'NO OBSERVED SLOTS\nNo points invented', transform=ax.transAxes,
                    ha='center', va='center', fontsize=10, color='#875757')
    for ax in list(axes.flat)[len(panels):]:
        ax.axis('off')
    perspective = 'IMAGE-PIXEL LAYOUT / PERSPECTIVE UNCORRECTED' if case['unit'] == 'bbox-height' else 'STAGE-WIDTH LAYOUT / INPUT CALIBRATION / PHYSICAL ACCURACY UNVERIFIED'
    fig.suptitle('%s | base link gate=%g | W=%gs | %.1f-%.1fs\n%s\n'
                 'medianPosition.source=predicted | NOT GT / NOT IDENTITY / NOT VERIFIED TOP VIEW | same case axes, origin included'
                 % (case['id'], case['linkMaxDistance'], series['windowSeconds'], page_start, page_start + 10, perspective), fontsize=15)
    fig.legend(handles=[Line2D([], [], color='#276998', marker='o', linestyle='none', label='Qualified selected slot (colors recycle)'),
                        Line2D([], [], color='#c6771e', marker='x', linestyle='none', label='Unqualified top-K (retained)'),
                        Line2D([], [], color='#92999f', marker='o', markerfacecolor='none', linestyle='none', label='Extra slot (retained)')],
               loc='lower center', ncol=3, frameon=False, fontsize=11)
    fig.tight_layout(rect=(0, .025, 1, .935), h_pad=1.5, w_pad=1)
    fig.savefig(path, dpi=100, facecolor='white')
    plt.close(fig)
    with Image.open(path) as image:
        image.verify()


def render(results_path, output):
    results = json.loads(results_path.read_text(encoding='utf-8-sig'))
    validate(results)
    authorize_results(results, results_path)
    output.mkdir(parents=True, exist_ok=True)
    sections, png_count, panel_count = [], 0, 0
    for case in results['cases']:
        limits = case_limits(case)
        body = ['<section id="%s"><h2>%s</h2><p>基准 link gate=%g；所有 W 和页使用统一轴范围：x=%s，y=%s，纵轴向下。</p>'
                % (case['id'], case['id'], case['linkMaxDistance'], escape(str(limits[0])), escape(str(limits[1])))]
        body.append('<p>%s。轴范围由所有窗口中位点加原点确定，不冒充视频全画幅范围；显示窗口中位脚点，不绘造地面透视。</p>'
                    % ('IMAGE-PIXEL LAYOUT / PERSPECTIVE UNCORRECTED，未校正图像布局，不是真实俯视图' if case['unit'] == 'bbox-height'
                       else '采用输入 stage-width 标定坐标；物理准确性未独立验证'))
        for series in case['analysis']['series']:
            last = series['windows'][-1]['centerTime']
            requested_times = [index / 2 for index in range(math.floor(last * 2 + 1e-9) + 1)]
            for page in range(max(1, math.floor(last / 10) + 1)):
                start = page * 10
                panels = [dict(requested=time, window=nearest_window(series['windows'], time))
                          for time in requested_times if start <= time < start + 10]
                filename = '%s-W%s-page%02d-layouts.png' % (case['id'], format(series['windowSeconds'], 'g').replace('.', 'p'), page + 1)
                plot_page(case, series, start, panels, limits, output / filename)
                body.append('<figure><figcaption>W=%g 秒 · %.1f–%.1f 秒 · <a href="%s">打开原尺寸 PNG</a></figcaption><a href="%s"><img loading="lazy" src="%s" alt="%s 的未确认窗口中位点布局"></a></figure>'
                            % (series['windowSeconds'], start, start + 10, filename, filename, filename, case['id']))
                body.append('<details><summary>本页完整时间与支持状态映射（%d 个窗口）</summary><table><tr><th>请求 / 秒</th><th>实际中心 / 秒</th><th>偏差 / 秒</th><th>状态</th><th>qualified / K</th></tr>' % len(panels))
                for panel in panels:
                    window = panel['window']
                    body.append('<tr><td>%.1f</td><td>%.6f</td><td>%+.6f</td><td>%s</td><td>%d / %d</td></tr>'
                                % (panel['requested'], window['centerTime'], window['centerTime'] - panel['requested'],
                                   state_text(window), window['qualifiedSlotCount'], case['expectedPeople']))
                body.append('</table></details>')
                png_count += 1
                panel_count += len(panels)
        body.append('</section>')
        sections.append('\n'.join(body))
    html = '''<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>窗口中位脚点布局预览</title>
<style>body{font:15px/1.65 system-ui,"Microsoft YaHei",sans-serif;color:#1a3447;background:#edf2f5;margin:0}main{max-width:1550px;margin:24px auto;padding:0 20px}header,section{padding:22px;background:white;border:1px solid #ccd7e0;margin-bottom:18px;border-radius:8px}p{overflow-wrap:anywhere}h1{font-size:28px}a{color:#155d82}figure{margin:18px 0}img{width:100%;height:auto;border:1px solid #d3dfe5}figcaption{font-weight:600}table{width:100%;border-collapse:collapse}th,td{border:1px solid #d1dbe2;padding:8px;text-align:left}details{margin:12px 0}summary{cursor:pointer}</style></head><body><main><header><h1>窗口中位脚点布局预览</h1>
<p>仅四开发 case 的基准关联门限；未读 GT、视频像素或身份字段。没有 ROI / 透视标定的 bbox-height 数据仍用图像像素坐标，不称真实俯视图。所有点均保留 <code>medianPosition.source=predicted</code>：这是模型观测的窗口中位值，不是人工真值，也不是舞者身份。</p>
<p>每 0.5 秒选择最近已计算窗口中心；标题明示真实中心与偏差。每页 4×5 小图覆盖 10 秒，末页不补造窗口。彩点为 qualified selected，橙叉为低支持 top-K，灰空心为 extra；sN 是局部 slotId，百分数为 coverage。橙底为 weak eligible，粉底为 ineligible，partial 另标。没有选取最佳门限。</p><p>配置 SHA-256：<code>CONFIG_HASH</code></p><nav>NAVIGATION</nav></header>SECTIONS</main></body></html>'''
    html = html.replace('CONFIG_HASH', escape(str(results.get('configSHA256', 'not supplied'))))
    html = html.replace('NAVIGATION', ' · '.join('<a href="#%s">%s</a>' % (case['id'], case['id']) for case in results['cases']))
    html = html.replace('SECTIONS', '\n'.join(sections))
    gallery = output / 'layouts.html'
    gallery.write_text(html, encoding='utf-8')
    if gallery.read_text(encoding='utf-8') != html:
        raise ValueError('Layout HTML read-back mismatch')
    return dict(cases=len(results['cases']), pngCount=png_count, verifiedPNGs=png_count, panels=panel_count,
                gallery=str(gallery.resolve()), output=str(output.resolve()))


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--results', type=Path, required=True)
    parser.add_argument('--out', type=Path, required=True)
    args = parser.parse_args()
    print(json.dumps(render(args.results.resolve(), args.out.resolve())), flush=True)


if __name__ == '__main__':
    main()
