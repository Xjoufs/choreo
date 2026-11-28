/**
 * 播放中切到后台、来电或锁屏：iOS 会暂停视频。这里同时把"正在播放"改成暂停，
 * 回来时按钮显示"播放"、画面停在离开时那一帧，不会出现按钮说在播、视频却停着（设计稿 H-08）。
 * 挂在根布局里，覆盖所有用编辑器播放状态的页面。不画任何东西。
 */
import { useEffect } from "react";
import { AppState } from "react-native";

import { useEditorDispatch, useEditorStateRef } from "../state/useEditor";

export default function PauseOnBackground() {
  const dispatch = useEditorDispatch();
  const stateRef = useEditorStateRef();
  useEffect(() => {
    const subscription = AppState?.addEventListener?.("change", (next) => {
      if (next !== "active" && stateRef.current.isPlaying) dispatch({ type: "SET_PLAYING", payload: false });
    });
    return () => { subscription?.remove?.(); };
  }, [dispatch, stateRef]);
  return null;
}
