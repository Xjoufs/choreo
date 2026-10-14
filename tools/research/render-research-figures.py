"""Source-backed scientific figures; annotations never replace source pixels."""
import argparse
import hashlib
import json
from pathlib import Path
import xml.etree.ElementTree as ET

import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt
from matplotlib.patches import Rectangle


def read(path):
    return json.loads(Path(path).read_text(encoding='utf-8-sig'))


def digest(path):
    with Path(path).open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def save(fig, stem, records):
    from PIL import Image
    for suffix in ['.png', '.svg']:
        file = Path(str(stem)+suffix)
        fig.savefig(file, dpi=100, facecolor='#f7fafc', bbox_inches='tight')
        if suffix == '.png':
            with Image.open(file) as image:
                image.verify()
        else:
            ET.parse(file)
        records.append(dict(path=str(file.resolve()), sha256=digest(file)))
    plt.close(fig)


def overlay(frame, diagnostic, label, stem, records):
    pixels = frame['framePath']
    if digest(pixels) != frame['frameSHA256']:
        raise ValueError('Original frame pixels changed')
    fig, ax = plt.subplots(figsize=(19.2, 11.3))
    ax.imshow(plt.imread(pixels), origin='upper')
    for d in frame['detections']:
        box = d['bbox']
        color = '#f8b84f' if d['confidence'] < .35 else '#43e6c4'
        ax.add_patch(Rectangle((box['x1'], box['y1']), box['x2']-box['x1'], box['y2']-box['y1'],
                               fill=False, edgecolor=color, linewidth=1.5))
        ax.text(box['x1'], max(16, box['y1']-7), 'D%d %.3f' % (d['detectionIndex'], d['confidence']),
                color=color, fontsize=11, bbox=dict(facecolor='#102d38', alpha=.8, pad=2, edgecolor='none'))
        for p in d['keypoints']:
            ax.scatter([p['x']], [p['y']], s=5+20*p['score'], color=color, alpha=.15+.85*p['score'], linewidths=0)
    p = diagnostic['proxyPoint']
    ax.scatter([p['x']], [p['y']], s=300, facecolors='none', edgecolors='#ff53c3', linewidths=2)
    ax.scatter([p['x']], [p['y']], marker='+', s=130, color='#ff53c3')
    ax.annotate('UNCONFIRMED PROXY (%d,%d)' % (p['x'], p['y']), (p['x'], p['y']),
                xytext=(max(20, p['x']-310), p['y']-100), color='#ffb7e4', fontsize=13,
                arrowprops=dict(arrowstyle='->', color='#ff53c3'), bbox=dict(facecolor='#122431', alpha=.9, edgecolor='none'))
    ax.set_xlim(0, frame['imageSize']['width']); ax.set_ylim(frame['imageSize']['height'], 0)
    ax.set_title(label+' | all detections >=0.1 + all 17 keypoints | PROXY, NOT USER CLICK', fontsize=14, pad=14)
    ax.set_xlabel('Original image pixels; amber confidence 0.1-0.35; green >=0.35. No detection invented.')
    ax.set_ylabel('image y (pixels)')
    save(fig, stem, records)


def plots(entry, output, records):
    obj = read(entry['analysisPath']); a, frames = obj['analysis'], obj['positionFrames']
    fig, axes = plt.subplots(3, 1, figsize=(14, 8), sharex=True, gridspec_kw=dict(height_ratios=[3, 1, 1]))
    colors = ['#126a88', '#df8140', '#6474b2']
    for W, color in zip(a['timeResolution']['windowSupportSeconds'], colors):
        windows = [w for w in a['windows'] if w['W'] == W]
        axes[0].plot([(w['start']+w['end'])/2 for w in windows], [float('nan') if w['spread'] is None else w['spread'] for w in windows],
                     color=color, label='W=%gs, all position sources' % W, linewidth=1.2)
    axes[0].set_ylabel('Temporal unordered-set spread\n(normalized image units)'); axes[0].legend(loc='upper right')
    times = [f['timestamp'] for f in frames]
    axes[1].step(times, [len(f['positions']) for f in frames], where='mid', color='#295e77', label='All anonymous detections')
    axes[1].axhline(entry['expectedPeople'], color='#b94848', linestyle='--', label='K (setup, not identity)')
    axes[1].set_ylabel('count'); axes[1].legend(loc='upper right', fontsize=8)
    for source, color in [('observed', '#16836d'), ('predicted', '#df8140'), ('review-confirmed', '#7454ad')]:
        axes[2].step(times, [sum(p['source'] == source for p in f['positions']) for f in frames], where='mid', color=color, label=source)
    axes[2].set_ylabel('source counts'); axes[2].set_xlabel('Actual source time (seconds)'); axes[2].legend(loc='upper right', fontsize=8)
    for ax in axes:
        ax.grid(alpha=.18)
    fig.suptitle(entry['id']+' | PERSPECTIVE UNCORRECTED / ROI PENDING | spread threshold pending; M1 NOT RUN', fontsize=13)
    fig.tight_layout(rect=(0, 0, 1, .95))
    save(fig, output/entry['id']/'spread-timeline', records)
    candidates = a['candidateScans'][0]['candidates'][:3]
    fig, axes = plt.subplots(1, 1+len(candidates), figsize=(5*(1+len(candidates)), 5), squeeze=False)
    groups = [(frames[0]['positions'], 'First-frame observed model anchors')]
    groups += [(c['representativePositions'], 'CANDIDATE %.3f-%.3fs\nrequired spread %.4f' % (c['start'], c['end'], c['requiredSpreadThreshold'])) for c in candidates]
    for ax, (points, title) in zip(axes[0], groups):
        for p in points:
            color = '#16836d' if p['source'] == 'observed' else '#df8140'
            ax.scatter(p['x'], p['y'], s=75, color=color, marker='o' if p['source'] == 'observed' else 'x')
        ax.set_xlim(0, 1); ax.set_ylim(1, 0); ax.set_aspect('equal'); ax.grid(alpha=.25)
        ax.set_xlabel('normalized image x'); ax.set_ylabel('normalized image y'); ax.set_title(title, fontsize=10)
    fig.suptitle(entry['id']+' | Layout preview, NOT physical top view | PERSPECTIVE UNCORRECTED\nAll anonymous points; no best-K subset; green observed, orange inferred/median; no identity labels', fontsize=13)
    fig.tight_layout(rect=(0, 0, 1, .85))
    save(fig, output/entry['id']/'formation-top-view', records)


def main():
    parser = argparse.ArgumentParser(); parser.add_argument('--out', type=Path, required=True); args = parser.parse_args()
    output = args.out.resolve(); inputs, results = read(output/'inputs.json'), read(output/'results.json')
    policy = read(inputs['policyPath'])
    allowed = {Path(policy['mandatoryOriginalVideo']).stem} | {c['id'] for c in policy['cases'] if c['partition'] == 'development'}
    if any(c['id'] not in allowed for c in results['cases']):
        raise ValueError('Sealed/unknown inputs forbidden before any pixels/analysis load')
    records = []
    for diagnostic in read(output/'diagnostics/selection-diagnostics.json')['cases']:
        if diagnostic['caseId'] not in allowed: raise ValueError('Unauthorized diagnostic')
        entry = next(c for c in inputs['cases'] if c['id'] == diagnostic['caseId'])
        det = read(entry['detectorPath'])
        if digest(entry['detectorPath']) != diagnostic['detectorSHA256']:
            raise ValueError('Diagnostic detections changed')
        overlay(det['frames'][0], diagnostic, diagnostic['caseId']+' first frame', output/'diagnostics'/(diagnostic['caseId']+'-first-overlay'), records)
        earliest = diagnostic['earliestDistinctReliableCandidate']
        frame = next(f for f in det['frames'] if f['frameIndex'] == earliest['frameIndex'])
        overlay(frame, diagnostic, diagnostic['caseId']+' earliest candidate t=%.3fs' % frame['timestamp'], output/'diagnostics'/(diagnostic['caseId']+'-earliest-overlay'), records)
    for entry in results['cases']:
        if digest(entry['analysisPath']) != entry['analysisSHA256']: raise ValueError('Analysis changed')
        plots(entry, output, records)
    (output/'figures.json').write_text(json.dumps(dict(schema='choreo-research-figures-v1',figures=records), indent=2)+'\n',encoding='utf-8')
    print(json.dumps(dict(event='research_figures_verified', count=len(records),output=str(output))),flush=True)


if __name__ == '__main__':
    main()
