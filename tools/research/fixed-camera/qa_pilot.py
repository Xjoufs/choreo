"""Render only the authorized studio pilot; never save automated human truth."""
import argparse
import ctypes
import json
import time
from pathlib import Path
import tkinter as tk
from PIL import ImageGrab, ImageStat

from annotate import AnnotationApp
from bundle_io import save_json_new
from policy import digest


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--bundle',required=True)
    parser.add_argument('--policy',required=True)
    parser.add_argument('--output',required=True)
    args = parser.parse_args()
    output = Path(args.output)
    output.mkdir(parents=True,exist_ok=False)
    root = tk.Tk()
    try:
        app = AnnotationApp(root,args.bundle,args.policy)
        root.update()
        hwnd = ctypes.windll.user32.GetAncestor(root.winfo_id(),2)
        snapshots = []
        low = next(f['index'] for f in app.bundle['frames'] if any(d['score'] < .1 for d in f['detections']))
        for label,index in [('first-screen',0),('low-untracked-candidates',low),('last-frame',len(app.bundle['frames'])-1)]:
            app.go(index)
            root.update_idletasks()
            root.update()
            assert app.detection_list.size() == len(app.bundle['frames'][index]['detections'])
            image = ImageGrab.grab(window=hwnd)
            if max(ImageStat.Stat(image).stddev) < 2:
                raise ValueError('Window capture was blank')
            target = output/(label+'.png')
            image.save(target)
            snapshots.append(dict(label=label,frame_index=index,path=str(target.resolve()),sha256=digest(target),
                                  size=list(image.size),candidate_rows=app.detection_list.size(),canvas_items=len(app.canvas.find_all())))
        app.go(0)
        app.play()
        until = time.perf_counter()+.5
        while time.perf_counter() < until:
            root.update()
            time.sleep(.01)
        app.playing = False
        playback_frame = app.index
        assert playback_frame > 0
        assert app.session['setup'] == [] and app.session['truth'] == [] and app.session['reviewed_frames'] == []
        controls = []
        def visit(widget):
            for child in widget.winfo_children():
                if child.winfo_class() == 'TButton':
                    controls.append(dict(text=child.cget('text'),mapped=bool(child.winfo_ismapped()),
                                         x=child.winfo_rootx()-root.winfo_rootx(),y=child.winfo_rooty()-root.winfo_rooty(),
                                         width=child.winfo_width(),height=child.winfo_height()))
                visit(child)
        visit(root)
        save_json_new(output/'GUI_EVIDENCE.json',dict(schema='fixed-camera-native-gui-evidence-v1',
            bundle_sha256=app.bundle_hash,window_title=root.title(),snapshots=snapshots,controls=controls,
            playback_advanced_to_frame=playback_frame,human_truth_count=0,user_annotations_written=False,user_pilot_confirmation=False))
        print(json.dumps(dict(event='native_gui_rendered',snapshots=snapshots,controls=len(controls),human_truth_count=0)))
    finally:
        root.destroy()


if __name__ == '__main__':
    main()
