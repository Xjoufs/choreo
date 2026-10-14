"""Read-only ROI research plots using authorized cached frames, never inference."""
import argparse
import csv
import hashlib
from html import escape
import json
import math
import os
from pathlib import Path
import sys

from PIL import Image, ImageDraw, ImageFont
from render_policy import authorize_manifest, authorize_results, assert_allowed_path, host_path


ALLOWED = {'1341_raw', 'case1', 'case3', 'case6'}
COLORS = ['#18e6a7', '#ffe14b', '#57baff', '#ff8c51', '#ed7eff', '#ffffff', '#92ee6a']


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def read_json(path):
    return json.loads(path.read_text(encoding='utf-8-sig'))


def font(size):
    for path in ['C:/Windows/Fonts/arial.ttf', '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf']:
        if Path(path).exists():
            return ImageFont.truetype(path, size)
    return ImageFont.load_default()


def nearest(frames, time):
    return min(frames, key=lambda frame: abs(frame['timestamp'] - time))


def in_polygon(point, polygon):
    x, y = point['x'], point['y']
    inside = False
    for a, b in zip(polygon, polygon[1:] + polygon[:1]):
        if (a['y'] > y) != (b['y'] > y):
            cross = a['x'] + (y - a['y']) * (b['x'] - a['x']) / (b['y'] - a['y'])
            if x < cross:
                inside = not inside
    return inside


def load_cases(inputs_path, setup_dir):
    inputs = read_json(inputs_path)
    if set(case['id'] for case in inputs['cases']) != ALLOWED:
        raise ValueError('Exactly the four authorized development cases are required')
    policy = authorize_results(inputs, inputs_path)
    cases = []
    for entry in inputs['cases']:
        case_id = entry['id']
        raw_path = assert_allowed_path(entry.get('rawPath') or inputs_path.parent / case_id / 'RAW_OBSERVATIONS.json', policy)
        manifest_path = assert_allowed_path(entry.get('frameManifestPath', entry.get('manifestPath')), policy)
        setup_path = assert_allowed_path(entry.get('setupPath') or setup_dir / (case_id + '.setup.json'), policy)
        gt_path = assert_allowed_path(setup_dir / (case_id + '.ground-truth.json'), policy)
        manifest = read_json(manifest_path)
        authorize_manifest(case_id, manifest, manifest_path, policy)
        raw, setup, gt = read_json(raw_path), read_json(setup_path), read_json(gt_path)
        for data in [raw, setup, gt]:
            if data['caseId'] != case_id or data['sourceSHA256'] != manifest['sourceSHA256']:
                raise ValueError('Case identity/source hash mismatch: ' + case_id)
        first = nearest(manifest['frames'], setup['setupTimestamp'])
        if first['frameSHA256'] != setup['frameSHA256']:
            raise ValueError('Setup frame differs from existing manifest: ' + case_id)
        cases.append(dict(id=case_id, entry=entry, raw=raw, setup=setup, gt=gt, manifest=manifest,
                          policy=policy, manifestPath=manifest_path, rawPath=raw_path,
                          setupPath=setup_path, gtPath=gt_path))
    return cases, policy


def overlay(case, time, width=1440):
    frame = nearest(case['manifest']['frames'], time)
    raw = next(row for row in case['raw']['frames'] if row['frameIndex'] == frame['frameIndex'])
    if raw['frameSHA256'] != frame['frameSHA256']:
        raise ValueError('Raw observations and manifest frame hashes differ')
    path = assert_allowed_path(frame['framePath'], case['policy'], case['manifestPath'].parent)
    actual_hash = digest(path)
    if actual_hash != frame['frameSHA256']:
        raise ValueError('Cached frame hash mismatch: ' + str(path))
    image = Image.open(path).convert('RGB')
    if image.size != (raw['imageSize']['width'], raw['imageSize']['height']):
        raise ValueError('Cached frame dimensions differ from raw observations')
    scale = width / image.width
    image = image.resize((width, round(image.height * scale)), Image.Resampling.LANCZOS)
    header, footer = 70, 38 + 27 * len(raw['detections'])
    canvas = Image.new('RGB', (width, header + image.height + footer), '#122035')
    canvas.paste(image, (0, header))
    draw = ImageDraw.Draw(canvas)
    draw.text((14, 7), f"{case['id']} | requested {time:.6f}s | actual {frame['timestamp']:.6f}s | frame {frame['frameIndex']}", font=font(21), fill='white')
    draw.text((14, 36), 'ROI only; NO homography. ALL raw detections. det# is frame-local, NOT person ID.', font=font(17), fill='#ccd8ec')
    polygon = case['setup']['roiPolygon']
    points = [(p['x'] * scale, p['y'] * scale + header) for p in polygon]
    draw.line(points + points[:1], fill='#ff3de8', width=5)
    records = []
    for detection in raw['detections']:
        index = detection['detectionIndex']
        color = COLORS[index % len(COLORS)]
        box, point = detection['bbox'], detection['position']
        rect = [box['x1'] * scale, box['y1'] * scale + header, box['x2'] * scale, box['y2'] * scale + header]
        draw.rectangle(rect, outline=color, width=3)
        label = f"det{index} {detection['confidence']:.2f}"
        label_box = draw.textbbox((rect[0], max(header, rect[1] - 22)), label, font=font(18))
        draw.rectangle(label_box, fill='#101c30')
        draw.text((rect[0], max(header, rect[1] - 22)), label, font=font(18), fill=color)
        px, py = point['x'] * scale, point['y'] * scale + header
        draw.ellipse((px - 6, py - 6, px + 6, py + 6), fill=color, outline='black', width=2)
        inside = in_polygon(point, polygon)
        text = f"det{index}: confidence={detection['confidence']:.3f}; pos=({point['x']:.1f},{point['y']:.1f}) {point['source']}/{point['method']}; ROI={'IN' if inside else 'OUT'}"
        draw.text((14, header + image.height + 12 + 27 * len(records)), text, font=font(max(11, round(18 * width / 1440))), fill=color)
        records.append(dict(detectionIndex=index, confidence=detection['confidence'], bbox=box,
                            position=point, positionInsideROI=inside))
    record = dict(requestedTime=time, actualTime=frame['timestamp'], frameIndex=frame['frameIndex'],
                  framePath=str(path), frameSHA256=actual_hash, detections=records)
    return canvas, record


def save_image(image, path):
    path.parent.mkdir(parents=True, exist_ok=True)
    image.save(path)
    with Image.open(path) as check:
        check.load()
        size = list(check.size)
    return dict(path=str(path.resolve()), sha256=digest(path), dimensions=size)


def old_selection(path, policy):
    index = read_json(assert_allowed_path(path, policy))
    entry = next(case for case in index['cases'] if case['id'] == '1341_raw')
    input_path = assert_allowed_path(entry['inputPath'], policy)
    roots_path = assert_allowed_path(entry['rootsPath'], policy)
    inputs, roots = read_json(input_path), read_json(roots_path)
    return dict(diagnosticOnly=True, runtimeConsumed=False, groundTruthAssignment=False,
                inputPath=str(input_path), inputSHA256=digest(input_path), seeds=inputs['seeds'],
                rootsPath=str(roots_path), rootsSHA256=digest(roots_path), seedTracklets=roots['seedTracklets'],
                confirmationStatus='Existing Step0 selections; no separate human-confirmation field in these two files',
                sourceSHA256=inputs['provenance']['sourceSHA256'])


def initial_outputs(cases, policy, args):
    output = args.out.resolve()
    output.mkdir(parents=True, exist_ok=True)
    report = dict(schema='choreo-roi-visual-diagnostics-v1', diagnosticOnly=True,
                  noInference=True, noNewDecode=True, noHomography=True, noPersonIdentityAssigned=True,
                  command=[sys.executable, *sys.argv], scriptSHA256=digest(Path(__file__)),
                  policySHA256=policy['policySHA256'], cases=[], outputs=[])
    for case in cases:
        image, frame_record = overlay(case, case['setup']['setupTimestamp'])
        artifact = save_image(image, output / (case['id'] + '-first-frame-roi-all-detections.png'))
        report['outputs'].append(artifact)
        report['cases'].append(dict(id=case['id'], rawPath=str(case['rawPath']), rawSHA256=digest(case['rawPath']),
                                    setupPath=str(case['setupPath']), setupSHA256=digest(case['setupPath']),
                                    gtPath=str(case['gtPath']), gtSHA256=digest(case['gtPath']),
                                    manifestPath=str(case['manifestPath']), manifestSHA256=digest(case['manifestPath']),
                                    selectedPoints=case['setup']['selectedPoints'], firstFrame=frame_record))
    original = next(case for case in cases if case['id'] == '1341_raw')
    interval = original['gt']['formations'][0]
    times = [interval['start'] + offset for offset in range(0, math.ceil(interval['end'] - interval['start']), 2)]
    times.append(interval['end'])
    records, tiles = [], []
    for time in times:
        tile, record = overlay(original, time, 960)
        records.append(record)
        report['outputs'].append(save_image(tile, output / '1341-interval1' / f"frame-{record['frameIndex']:04d}.png"))
        tiles.append(tile)
    tile_height = max(tile.height for tile in tiles)
    sheet = Image.new('RGB', (2880, tile_height * math.ceil(len(tiles) / 3)), '#122035')
    for index, tile in enumerate(tiles):
        sheet.paste(tile, ((index % 3) * 960, (index // 3) * tile_height))
    report['outputs'].append(save_image(sheet, output / '1341-interval1-contact-sheet.png'))
    report['intervalDiagnostic'] = dict(start=interval['start'], end=interval['end'], sampling='approximately every 2 seconds plus end', frames=records)
    if args.old_inputs:
        report['oldSelection'] = old_selection(args.old_inputs, policy)
    report_path = output / 'VISUAL_DIAGNOSTICS.json'
    report_path.write_text(json.dumps(report, indent=2) + '\n', encoding='utf-8')
    read_json(report_path)
    links = ''.join('<li><a href="' + escape(Path(row['path']).relative_to(output).as_posix()) + '">' + escape(Path(row['path']).name) + '</a></li>' for row in report['outputs'])
    (output / 'index.html').write_text('<!doctype html><meta charset="utf-8"><title>ROI diagnostics</title><h1>ROI-only diagnostics</h1><p>Existing decoded frames; all raw detections; no new inference, no homography, no assigned dancer identity.</p><ul>' + links + '</ul>', encoding='utf-8')
    print(json.dumps(dict(reportPath=str(report_path), images=len(report['outputs']), exitStatus=0)))


def plot_candidate(case, variant, gate, series, score, page_start, page_end, path):
    import matplotlib
    matplotlib.use('Agg')
    import matplotlib.pyplot as plt
    import numpy as np
    from matplotlib.offsetbox import AnnotationBbox, OffsetImage
    windows = [row for row in series['windows'] if page_start <= row['centerTime'] <= page_end]
    times = [row['centerTime'] for row in windows]
    cfg = score['configuration']
    family = cfg['family']
    excluded = {row['intervalIndex'] for row in score['metrics']['excludedTruncated']}
    fig, axes = plt.subplots(8, 1, figsize=(20, 19), sharex=True,
                             gridspec_kw={'height_ratios': [0.7, 2, 1.2, 1.2, 1.1, 1.7, 1.7, 1.4]})
    fig.suptitle(f"{case['id']} | {cfg['mode']} {family} | gate={cfg['linkDistance']} scale={cfg['scaleSeconds']}s Tmin={cfg['T_min']}s threshold={cfg['threshold']}\nCandidate only; slots are local motion continuity, NOT dancer IDs. ROI only / bbox-height metric / no homography.", fontsize=13)
    for ax in axes:
        ax.grid(alpha=.2)
        for index, interval in enumerate(case['gt']['formations']):
            ax.axvspan(interval['start'], interval['end'], color='#777777' if index in excluded else '#66b5ff',
                       alpha=.12, hatch='///' if index in excluded else None)
        ax.set_xlim(page_start, page_end)
    for index, interval in enumerate(case['gt']['formations']):
        axes[0].broken_barh([(interval['start'], interval['end'] - interval['start'])], (.58, .28),
                            facecolors='#777777' if index in excluded else '#2682d9', hatch='///' if index in excluded else None)
    for interval in score['segments']:
        axes[0].broken_barh([(interval['start'], interval['end'] - interval['start'])], (.10, .28), facecolors='#d77824')
    axes[0].set_ylim(0, 1)
    axes[0].set_yticks([.24, .72], ['candidate', 'GT'])
    axes[0].set_title('Blue = scored review-confirmed GT; grey hatch = excluded-truncated (both boundaries excluded)', fontsize=10, loc='left')
    for row in windows:
        if row['partialWindow'] or not row['eligibleForSegments']:
            axes[1].axvspan(row['centerTime'] - .04, row['centerTime'] + .04, color='#999999', alpha=.16)
    metric = [row[family] if row[family] is not None else np.nan for row in windows]
    axes[1].plot(times, metric, color='black', lw=2, label='aggregate ' + family)
    axes[1].axhline(cfg['threshold'], color='#bf3028', ls='--', label='threshold')
    traces = {}
    for row in windows:
        values = row['slots'] if family == 'spread' else row['pairs']
        for item in values:
            key = str(item['slotId']) if family == 'spread' else f"{item['leftSlotId']}->{item['rightSlotId']}"
            traces.setdefault(key, []).append((row['centerTime'], item['spread'] if family == 'spread' else item['normalizedDistance']))
    for key, samples in traces.items():
        axes[1].plot([p[0] for p in samples], [p[1] for p in samples], lw=.6, alpha=.6)
    axes[1].set_ylabel(f'{family}\n(box-height units)')
    axes[1].legend(loc='upper right', fontsize=8)
    axes[1].text(.005, .96, 'thin = ALL per-slot spread / per-pair drift; grey = partial or ineligible', transform=axes[1].transAxes, va='top', fontsize=8)
    if family == 'spread':
        for key, label in [('actualSelectedSlotCount', 'selected'), ('qualifiedSlotCount', 'qualified'), ('missingSlotCount', 'missing'), ('extraSlotCount', 'extra slots')]:
            axes[2].step(times, [r[key] for r in windows], where='mid', label=label)
        axes[4].step(times, [int(r['possibleFragmentation']) for r in windows], where='mid', label='possible fragmentation')
        axes[4].step(times, [r['unqualifiedSelectedSlotCount'] for r in windows], where='mid', label='unqualified selected')
    else:
        axes[2].step(times, [r['selectedPairCount'] for r in windows], where='mid', label='selected pairs')
        axes[2].step(times, [sum(s['qualifiedForMatching'] for s in r['left']['slots']) for r in windows], where='mid', label='qualified left')
        axes[2].step(times, [sum(s['qualifiedForMatching'] for s in r['right']['slots']) for r in windows], where='mid', label='qualified right')
        axes[4].step(times, [r['unmatchedLeftCount'] for r in windows], where='mid', label='unmatched left')
        axes[4].step(times, [r['unmatchedRightCount'] for r in windows], where='mid', label='unmatched right')
    axes[2].axhline(case['entry']['expectedPeople'], color='black', ls=':', label='K')
    axes[2].set_ylabel('slot / pair count')
    axes[2].legend(loc='upper right', ncol=4, fontsize=8)
    frames = [r for r in variant['motionFrames'] if page_start <= r['timestamp'] <= page_end]
    raw_by_index = {r['frameIndex']: r for r in case['raw']['frames']}
    counts = [len(r['points']) for r in frames]
    axes[3].step([r['timestamp'] for r in frames], counts, where='mid', label='retained positions')
    axes[3].step([r['timestamp'] for r in frames], [len(raw_by_index[r['frameIndex']]['detections']) for r in frames], where='mid', label='ALL raw detections', alpha=.7)
    axes[3].step([r['timestamp'] for r in frames], [max(0, n-case['entry']['expectedPeople']) for n in counts], where='mid', label='retained extras above K')
    axes[3].axhline(case['entry']['expectedPeople'], color='black', ls=':')
    axes[3].set_ylabel('frame count')
    axes[3].legend(loc='upper right', ncol=3, fontsize=8)
    axes[4].step(times, [int(r['weak']) for r in windows], where='mid', label='weak')
    axes[4].set_ylabel('continuity warning')
    axes[4].legend(loc='upper right', ncol=3, fontsize=8)
    cmap = plt.get_cmap('tab20')
    for slot in gate['slots']:
        samples = [s for s in slot['samples'] if page_start <= s['timestamp'] <= page_end]
        if not samples:
            continue
        for ax, field in [(axes[5], 'x'), (axes[6], 'y')]:
            ax.plot([s['timestamp'] for s in samples], [s[field] for s in samples], color=cmap(slot['slotId'] % 20), lw=.9, marker='.', ms=2)
            ax.text(samples[-1]['timestamp'], samples[-1][field], str(slot['slotId']), fontsize=6, color=cmap(slot['slotId'] % 20))
    axes[5].set_ylabel('local slot x (image px)')
    axes[6].set_ylabel('local slot y (image px)')
    axes[6].invert_yaxis()
    axes[7].set_xlabel('source presentation time (seconds); thumbnails every 0.5 s at requested x; labels = actual cached frame PTS')
    axes[7].set_xticks(np.arange(page_start, page_end + .001, .5))
    axes[7].set_ylim(0, 1)
    axes[7].set_yticks([])
    axes[7].set_ylabel('native frame\nROI + ALL boxes')
    for requested in np.arange(page_start, page_end + .001, .5):
        tile, record = overlay(case, float(requested), 480)
        frame_height = round(case['raw']['frames'][0]['imageSize']['height'] / case['raw']['frames'][0]['imageSize']['width'] * 480)
        tile = tile.crop((0, 70, 480, 70 + frame_height))
        tile.thumbnail((86, 52))
        axes[7].add_artist(AnnotationBbox(OffsetImage(tile, zoom=.9), (requested, .60), frameon=False, annotation_clip=True))
        axes[7].text(requested, .15, f"{record['actualTime']:.3f}", ha='center', fontsize=5.5)
    fig.tight_layout(rect=[0, 0, 1, .95])
    path.parent.mkdir(parents=True, exist_ok=True)
    fig.savefig(path, dpi=120)
    plt.close(fig)
    with Image.open(path) as check:
        check.load()
    return dict(path=str(path.resolve()), sha256=digest(path), candidateId=cfg['id'], start=page_start, end=page_end)


def plot_layouts(case, series, score, page_start, page_end, path):
    import matplotlib.pyplot as plt
    fig, axes = plt.subplots(4, 5, figsize=(22, 13))
    cfg = score['configuration']
    fig.suptitle(f"{case['id']} {cfg['mode']} {cfg['family']} | anonymous window median positions, image pixels (NOT bird's-eye)\nNO homography / NOT dancer identities / every 0.5 s; circle = qualified selected, x = other slot", fontsize=13)
    size = case['raw']['frames'][0]['imageSize']
    for index, ax in enumerate(axes.flat):
        requested = page_start + index * .5
        if requested > page_end:
            ax.axis('off')
            continue
        row = min(series['windows'], key=lambda r: abs(r['centerTime'] - requested))
        ax.set_xlim(0, size['width'])
        ax.set_ylim(size['height'], 0)
        polygon = case['setup']['roiPolygon']
        ax.plot([p['x'] for p in polygon + polygon[:1]], [p['y'] for p in polygon + polygon[:1]], color='#df30c7', lw=.8)
        ax.set_aspect('equal')
        ax.grid(alpha=.15)
        ax.tick_params(labelsize=6)
        if cfg['family'] == 'spread':
            for slot in row['slots']:
                point = slot['medianPosition']
                chosen = slot['selected'] and slot['qualifiedForSegments']
                color = '#15843a' if chosen else '#b9802f' if slot['selected'] else '#999999'
                ax.scatter(point['x'], point['y'], s=22, c=color, marker='o' if chosen else 'x')
                ax.text(point['x'], point['y'], str(slot['slotId']), fontsize=6, color=color)
        else:
            left = {s['slotId']: s for s in row['left']['slots']}
            right = {s['slotId']: s for s in row['right']['slots']}
            chosen_l = {p['leftSlotId'] for p in row['pairs'] if p['selected']}
            chosen_r = {p['rightSlotId'] for p in row['pairs'] if p['selected']}
            for side, slots, chosen in [('L', left, chosen_l), ('R', right, chosen_r)]:
                for sid, slot in slots.items():
                    point = slot['medianPosition']
                    color = '#216db8' if side == 'L' else '#d17a21'
                    ax.scatter(point['x'], point['y'], s=20, c=color, marker='o' if sid in chosen else 'x')
                    ax.text(point['x'], point['y'], side + str(sid), fontsize=5.5, color=color)
            for pair in row['pairs']:
                if pair['selected']:
                    a, b = left[pair['leftSlotId']]['medianPosition'], right[pair['rightSlotId']]['medianPosition']
                    ax.plot([a['x'], b['x']], [a['y'], b['y']], '--', color='#666666', lw=.7)
        state = 'PARTIAL' if row['partialWindow'] else 'eligible' if row['eligibleForSegments'] else 'ineligible'
        ax.set_title(f"req {requested:.2f} / center {row['centerTime']:.3f}\n{state}; {cfg['family']}={row[cfg['family']]!s:.8}", fontsize=8)
    fig.tight_layout(rect=[0, 0, 1, .94])
    fig.savefig(path, dpi=120)
    plt.close(fig)
    with Image.open(path) as check:
        check.load()
    return dict(path=str(path.resolve()), sha256=digest(path), candidateId=cfg['id'], start=page_start, end=page_end)


def technical_diagnosis(case, variant, series, configuration, time):
    window = min(series['windows'], key=lambda row: abs(row['centerTime'] - time))
    frame = nearest(variant['motionFrames'], time)
    raw = next(row for row in case['raw']['frames'] if row['frameIndex'] == frame['frameIndex'])
    value = window[configuration['family']]
    tags = []
    if window['partialWindow']:
        tags.append('edge-sampling-partial-window')
    if not window['eligibleForSegments'] and not window['partialWindow']:
        tags.append('coverage-or-qualified-slot-count-insufficient')
    if configuration['mode'] == 'roi' and len(frame['points']) < len(raw['detections']):
        tags.append('ROI-position-points-filtered-not-proof-people-outside-ground')
    stable_value = value is not None and (value <= configuration['threshold'] if configuration['family'] == 'spread' else value < configuration['threshold'])
    if value is not None and not stable_value:
        tags.append('metric-above-threshold-motion-or-observation-change')
    if stable_value and window['eligibleForSegments']:
        tags.append('metric-below-threshold-at-nearest-window-check-run-and-support-expansion')
    return dict(tags=tags or ['unknown-from-nearest-window'], requestedTime=time,
                closestWindowTime=window['centerTime'], closestFramePTS=frame['timestamp'],
                rawCount=len(raw['detections']), retainedCount=len(frame['points']), metric=value,
                threshold=configuration['threshold'], eligible=window['eligibleForSegments'],
                partial=window['partialWindow'], weak=window['weak'],
                qualifiedSlots=window.get('qualifiedSlotCount'), selectedPairs=window.get('selectedPairCount'),
                unmatchedLeft=window.get('unmatchedLeftCount'), unmatchedRight=window.get('unmatchedRightCount'),
                physicalCause='Bystander/occlusion/foot-lift not inferred from numeric count alone; inspect linked images',
                evidenceScope='Nearest window at expanded event time, not necessarily its generating center; neighborhood evidence, not confirmed cause')


def interval_diagnostics(case, variants, evaluation, output):
    start, end = case['gt']['formations'][0]['start'], case['gt']['formations'][0]['end']
    raw_frames = case['raw']['frames']
    polygon = case['setup']['roiPolygon']
    exact_visual_dancers = {36: [0, 1, 2], 56: [0, 1, 2], 76: [0, 1, 5], 96: [0, 1, 5],
                            116: [0, 1, 2], 136: [0, 1, 4], 156: [0, 1, 2], 176: [0, 1, 2],
                            196: [0, 1, 2], 204: [0, 2, 5]}
    def classify(slot, samples):
        # Spatial-band inference is diagnostic only, never an identity or runtime input.
        xs = [sample['x'] for sample in samples]
        category = 'unknown'
        if xs and max(xs) < 1450:
            category = 'likely-dancer-visual-spatial-band'
        elif xs and min(xs) > 1500:
            category = 'likely-bystander-visual-spatial-band'
        exact = [sample for sample in samples if sample['frameIndex'] in exact_visual_dancers]
        dancer = sum(sample['observationIndex'] in exact_visual_dancers[sample['frameIndex']] for sample in exact)
        return dict(category=category, basis='1341 interval1 contact-sheet spatial band: x<1450 likely dancer, x>1500 likely bystander, mixed/boundary unknown; no GT IDs',
                    imageEvidenceSamples=len(exact), imageEvidenceLikelyDancerSamples=dancer,
                    imageEvidenceOtherSamples=len(exact)-dancer)
    rows, summary = [], []
    for mode, variant in variants.items():
        for gate in variant['gates']:
            slots = {s['slotId']: s for s in gate['slots']}
            for series in gate['series']:
                family, scale = series['family'], series['scaleSeconds']
                support = scale/2 if family == 'spread' else scale
                series_rows = []
                for window in series['windows']:
                    if not start <= window['centerTime'] <= end:
                        continue
                    a, b = window['centerTime']-support, window['centerTime']+support
                    observations = [d for f in raw_frames if a-1e-9 <= f['timestamp'] <= b+1e-9 for d in f['detections']]
                    retained = sum(in_polygon(d['position'], polygon) for d in observations)
                    slot_rows = []
                    side_rows = [('center', window['slots'])] if family == 'spread' else [('left', window['left']['slots']), ('right', window['right']['slots'])]
                    for side, values in side_rows:
                        for slot in values:
                            selected = slot.get('selected', any(p['selected'] and p[side + 'SlotId'] == slot['slotId'] for p in window.get('pairs', [])))
                            lo, hi = (a, b) if side == 'center' else (window[side]['startTime'], window[side]['endTime'])
                            samples = [s for s in slots[slot['slotId']]['samples'] if lo-1e-9 <= s['timestamp'] <= hi+1e-9]
                            slot_rows.append(dict(slot, side=side, selected=selected, diagnosticClass=classify(slot, samples)))
                    selected_rows = [s for s in slot_rows if s['selected']]
                    categories = [s['diagnosticClass']['category'] for s in selected_rows]
                    row = dict(mode=mode, linkDistance=gate['linkDistance'], family=family, scaleSeconds=scale,
                               centerTime=window['centerTime'], supportStart=a, supportEnd=b,
                               value=window[family], eligible=window['eligibleForSegments'], weak=window['weak'],
                               partial=window['partialWindow'], rawPositionSamples=len(observations),
                               roiRetainedPositionSamples=retained, roiRetainedSampleFraction=retained/len(observations) if observations else None,
                               selectedLikelyDancer=sum(c.startswith('likely-dancer') for c in categories),
                               selectedLikelyBystander=sum(c.startswith('likely-bystander') for c in categories),
                               selectedUnknown=categories.count('unknown'), slots=slot_rows,
                               pairs=window.get('pairs'), unmatchedLeft=window.get('unmatchedLeftCount'), unmatchedRight=window.get('unmatchedRightCount'))
                    rows.append(row)
                    series_rows.append(row)
                summary.append(dict(mode=mode, linkDistance=gate['linkDistance'], family=family, scaleSeconds=scale,
                                    windows=len(series_rows), eligible=sum(r['eligible'] for r in series_rows),
                                    insufficient=sum(not r['eligible'] for r in series_rows),
                                    selectedLikelyDancer=sum(r['selectedLikelyDancer'] for r in series_rows),
                                    selectedLikelyBystander=sum(r['selectedLikelyBystander'] for r in series_rows),
                                    selectedUnknown=sum(r['selectedUnknown'] for r in series_rows)))
    candidates = []
    result = next(c for c in evaluation['cases'] if c['id'] == '1341_raw')
    for group in evaluation['groups']:
        score = next(s for s in result['scores'] if s['configuration']['id'] == group['candidateId'])
        cfg = score['configuration']
        matched = [r for r in rows if r['mode']==cfg['mode'] and r['family']==cfg['family'] and r['linkDistance']==cfg['linkDistance'] and r['scaleSeconds']==cfg['scaleSeconds']]
        candidates.append(dict(configuration=cfg, windows=len(matched),
                               insufficientCoverageOrSlots=sum(not r['eligible'] for r in matched),
                               eligibleAboveThreshold=sum(r['eligible'] and r['value'] is not None and r['value']>cfg['threshold'] for r in matched),
                               eligibleAtOrBelowThreshold=sum(r['eligible'] and r['value'] is not None and r['value']<=cfg['threshold'] for r in matched),
                               selectedLikelyDancer=sum(r['selectedLikelyDancer'] for r in matched),
                               selectedLikelyBystander=sum(r['selectedLikelyBystander'] for r in matched),
                               selectedUnknown=sum(r['selectedUnknown'] for r in matched)))
    path = output / '1341_INTERVAL1_WINDOW_DIAGNOSTICS.json'
    path.write_text(json.dumps(dict(diagnosticOnly=True, runtimeConsumed=False, interval=[start,end],
                                    classMethod='Visual spatial-band hypotheses, NOT person IDs or ground truth; slot-window occurrences are not unique people',
                                    visualSampleMap=exact_visual_dancers, rows=rows), separators=(',', ':'))+'\n', encoding='utf-8')
    csv_path = path.with_suffix('.csv')
    fields = [key for key in rows[0] if key not in ['slots', 'pairs']]
    with csv_path.open('w', newline='', encoding='utf-8') as handle:
        writer = csv.DictWriter(handle, fields)
        writer.writeheader()
        writer.writerows({key: row[key] for key in fields} for row in rows)
    summary_path = output / '1341_INTERVAL1_SUMMARY.json'
    summary_path.write_text(json.dumps(dict(interval=[start,end], rows=len(rows), bySeries=summary, candidates=candidates,
                                           interpretation='Counts of selected slot-window occurrences, drift counts both sides; not unique people. GT means stable formation geometry, not stationary ankles. ROI tests detected/predicted ankle points, not true floor contact.'), indent=2)+'\n', encoding='utf-8')
    for p in [path, summary_path]:
        read_json(p)
    return [dict(path=str(p), sha256=digest(p)) for p in [path, csv_path, summary_path]]


def evaluate_outputs(cases, policy, args):
    replay_path, evaluation_path = args.replay.resolve(), args.evaluation.resolve()
    replay, evaluation = read_json(replay_path), read_json(evaluation_path)
    authorize_results(replay, replay_path)
    if replay['policySHA256'] != policy['policySHA256'] or evaluation['policySHA256'] != policy['policySHA256']:
        raise ValueError('Replay/evaluation policy pin differs')
    output = args.out.resolve()
    report = dict(schema='choreo-roi-candidate-visuals-v1', replayPath=str(replay_path), replaySHA256=digest(replay_path),
                  evaluationPath=str(evaluation_path), evaluationSHA256=digest(evaluation_path),
                  scriptPath=str(Path(__file__).resolve()), scriptSHA256=digest(Path(__file__)),
                  command=[sys.executable, *sys.argv], diagnosticOnly=True, noRuntimeFeedback=True,
                  plots=[], layouts=[], thumbnails=[], events=[], boundaryFrames=[], candidateErrors=[], intervalDiagnostics=[])
    previous_path = output / 'CANDIDATE_VISUALS.json'
    previous = read_json(previous_path) if previous_path.exists() else None
    reusable = previous and previous['replaySHA256'] == report['replaySHA256'] and previous['evaluationSHA256'] == report['evaluationSHA256']
    for case in cases:
        entry = next(c for c in replay['cases'] if c['id'] == case['id'])
        result = next(c for c in evaluation['cases'] if c['id'] == case['id'])
        if result['gt']['sha256'] != digest(case['gtPath']):
            raise ValueError('Evaluation GT pin differs from overlay GT')
        cache = {}
        contexts = {}
        if reusable:
            for row in previous['boundaryFrames']:
                if row['caseId'] == case['id']:
                    path = Path(row['path'])
                    if digest(path) != row['sha256']:
                        raise ValueError('Existing rendered frame changed: ' + str(path))
                    with Image.open(path) as check:
                        check.load()
                    cache[row['frameIndex']] = {key: value for key, value in row.items() if key != 'caseId'}
        def frame_artifact(time):
            raw_frame = nearest(case['manifest']['frames'], time)
            index = raw_frame['frameIndex']
            if index not in cache:
                image, record = overlay(case, raw_frame['timestamp'], 960)
                path = output / case['id'] / 'boundary-frames' / f'frame-{index:04d}.png'
                artifact = save_image(image, path)
                cache[index] = dict(**artifact, frameIndex=index, actualTime=raw_frame['timestamp'],
                                    sourceFramePath=record['framePath'], sourceFrameSHA256=record['frameSHA256'])
            return dict(requestedTime=time, **cache[index])
        # Frame links exist for every reported combination, not only winning candidates.
        for score in result['scores']:
            detail = score['metrics']['details']
            events = []
            for field in ['falsePositives', 'falseNegatives']:
                for event in detail[field]:
                    ref = frame_artifact(event['time'])
                    events.append(dict(classification=field, **event, imagePath=ref['path'], actualFrameTime=ref['actualTime']))
            report['events'].append(dict(caseId=case['id'], configuration=score['configuration'], events=events,
                                         possibleOffsetsCount=len(detail['possibleOffsets']),
                                         possibleOffsetsNote='NOT matches/TPs; all pair endpoints reuse the FP/FN image links above; exact pairs remain in EVALUATION.json'))
        print(json.dumps(dict(event='BOUNDARY_IMAGES', caseId=case['id'], uniqueFrames=len(cache))), flush=True)
        # Half-second contact sheets are shared by the four candidate groups.
        last = entry['sourceBounds']['lastPTS']
        for page_start in range(0, math.ceil(last), 10):
            page_end = min(page_start + 10, last)
            times = [page_start + .5 * n for n in range(20) if page_start + .5 * n <= page_end]
            thumbs, rows = [], []
            for time in times:
                ref = frame_artifact(time)
                with Image.open(ref['path']) as source:
                    tile = source.convert('RGB')
                    tile.thumbnail((480, 480))
                panel = Image.new('RGB', (480, 520), '#122035')
                panel.paste(tile, (0, 38))
                ImageDraw.Draw(panel).text((8, 6), f"req {time:.2f}s / PTS {ref['actualTime']:.4f}s", font=font(20), fill='white')
                thumbs.append(panel)
                rows.append(ref)
            sheet = Image.new('RGB', (2400, 520 * math.ceil(len(thumbs) / 5)), '#122035')
            for i, tile in enumerate(thumbs):
                sheet.paste(tile, ((i % 5) * 480, (i // 5) * 520))
            artifact = save_image(sheet, output / case['id'] / f'thumbnails-{page_start:03d}-{math.ceil(page_end):03d}.png')
            report['thumbnails'].append(dict(caseId=case['id'], start=page_start, end=page_end, frames=rows, **artifact))
        variants = {}
        for group in evaluation['groups']:
            mode = group['mode']
            if mode not in variants:
                pin = next(row for row in entry['variants'] if row['mode'] == mode)
                path = assert_allowed_path(pin['path'], policy)
                if digest(path) != pin['sha256']:
                    raise ValueError('Variant hash mismatch')
                variants[mode] = read_json(path)
            variant = variants[mode]
            score = next(row for row in result['scores'] if row['configuration']['id'] == group['candidateId'])
            cfg = score['configuration']
            gate = next(row for row in variant['gates'] if row['linkDistance'] == cfg['linkDistance'])
            series = next(row for row in gate['series'] if row['family'] == cfg['family'] and row['scaleSeconds'] == cfg['scaleSeconds'])
            for field in ['falsePositives', 'falseNegatives']:
                for event in score['metrics']['details'][field]:
                    key = round(event['time'], 6)
                    if key not in contexts:
                        images = [frame_artifact(event['time'] + offset) for offset in [-.5, 0, .5]]
                        with_images = []
                        for offset, ref in zip([-.5, 0, .5], images):
                            with Image.open(ref['path']) as image:
                                tile = image.convert('RGB')
                            panel = Image.new('RGB', (960, tile.height + 44), '#122035')
                            panel.paste(tile, (0, 44))
                            ImageDraw.Draw(panel).text((12, 8), f"boundary {event['time']:.6f}s {offset:+.1f}s | actual {ref['actualTime']:.4f}s", font=font(20), fill='white')
                            with_images.append(panel)
                        context = Image.new('RGB', (2880, max(im.height for im in with_images)), '#122035')
                        for index, panel in enumerate(with_images):
                            context.paste(panel, (960 * index, 0))
                        artifact = save_image(context, output / case['id'] / 'boundary-context' / f"at-{key:010.6f}.png")
                        contexts[key] = dict(**artifact, frames=images)
                    report['candidateErrors'].append(dict(caseId=case['id'], candidateId=cfg['id'], classification=field,
                                                           **event, context=contexts[key], technicalDiagnosis=technical_diagnosis(case, variant, series, cfg, event['time'])))
            for page_start in range(0, math.ceil(last), 10):
                page_end = min(page_start + 10, last)
                path = output / case['id'] / f"{mode}-{cfg['family']}-{page_start:03d}-{math.ceil(page_end):03d}.png"
                report['plots'].append(dict(caseId=case['id'], **plot_candidate(case, variant, gate, series, score, page_start, page_end, path)))
                layout_path = path.with_name(path.stem + '-median-layouts.png')
                report['layouts'].append(dict(caseId=case['id'], **plot_layouts(case, series, score, page_start, page_end, layout_path)))
            print(json.dumps(dict(event='CANDIDATE_PLOTS', caseId=case['id'], mode=mode, family=cfg['family'])), flush=True)
        if case['id'] == '1341_raw':
            report['intervalDiagnostics'] = interval_diagnostics(case, variants, evaluation, output)
            print(json.dumps(dict(event='INTERVAL_DIAGNOSTICS', caseId=case['id'], paths=report['intervalDiagnostics'])), flush=True)
        report['boundaryFrames'].extend(dict(caseId=case['id'], **row) for row in cache.values())
    report_path = output / 'CANDIDATE_VISUALS.json'
    report_path.write_text(json.dumps(report, separators=(',', ':')) + '\n', encoding='utf-8')
    read_json(report_path)
    sections = []
    for case in cases:
        sections.append('<h2>' + case['id'] + '</h2><ul>')
        sections.append('<li><a href="' + case['id'] + '-first-frame-roi-all-detections.png">First frame: ROI and all retained detection boxes</a></li>')
        for row in report['plots'] + report['layouts'] + report['thumbnails']:
            if row['caseId'] == case['id']:
                sections.append('<li><a href="' + escape(Path(row['path']).relative_to(output).as_posix()) + '">' + escape(Path(row['path']).name) + '</a></li>')
        sections.append('</ul>')
        sections.append('<details><summary>Candidate FP / FN boundary contexts</summary><table><tr><th>configuration</th><th>type</th><th>event</th><th>time</th><th>evidence</th><th>nearest-window diagnosis (not physical truth)</th></tr>')
        for row in report['candidateErrors']:
            if row['caseId'] == case['id']:
                link = Path(row['context']['path']).relative_to(output).as_posix()
                sections.append('<tr><td>' + escape(row['candidateId']) + '</td><td>' + row['classification'] + '</td><td>' + row['kind'] + '</td><td>' + format(row['time'], '.6f') + '</td><td><a href="' + escape(link) + '">-0.5 / boundary / +0.5 s</a></td><td>' + escape(json.dumps(row['technicalDiagnosis'])) + '</td></tr>')
        sections.append('</table></details>')
    diagnostics = '<h2>1341 first static interval: diagnostic only</h2><ul>' + ''.join(
        '<li><a href="' + name + '">' + name + '</a></li>' for name in [
            '1341-interval1-contact-sheet.png', '1341_INTERVAL1_WINDOW_DIAGNOSTICS.csv',
            '1341_SELECTED_SLOT_AUDIT.csv', '1341_SELECTED_SLOT_SUMMARY.json']) + '</ul>'
    (output / 'candidate-index.html').write_text('<!doctype html><meta charset="utf-8"><title>ROI candidate comparison</title><h1>Candidate-only visual comparison</h1><p>GT never consumed by replay. Local slots are NOT identities. All boundary links for every configuration are in <a href="CANDIDATE_VISUALS.json">CANDIDATE_VISUALS.json</a>. Blue bands are scored GT; grey hatched bands are excluded-truncated, including both boundaries; orange segments are candidate predictions. Existing cached source frames only.</p>' + diagnostics + ''.join(sections), encoding='utf-8')
    print(json.dumps(dict(event='CANDIDATE_VISUALS_COMPLETE', path=str(report_path), plots=len(report['plots']), layouts=len(report['layouts']), thumbnails=len(report['thumbnails']), boundaryFrames=len(report['boundaryFrames']), exitStatus=0)), flush=True)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--inputs', type=Path, required=True)
    parser.add_argument('--setup-dir', type=Path, required=True)
    parser.add_argument('--out', type=Path, required=True)
    parser.add_argument('--old-inputs', type=Path)
    parser.add_argument('--replay', type=Path)
    parser.add_argument('--evaluation', type=Path)
    args = parser.parse_args()
    os.environ.setdefault('MPLCONFIGDIR', str(args.out.resolve() / 'mpl-cache'))
    cases, policy = load_cases(args.inputs.resolve(), args.setup_dir.resolve())
    if args.replay and args.evaluation:
        evaluate_outputs(cases, policy, args)
    else:
        initial_outputs(cases, policy, args)


if __name__ == '__main__':
    main()
