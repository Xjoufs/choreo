/**
 * T-027 — 技术验证 Demo 页面路由
 *
 * 通过 Expo Router 导航到 /demo 即可运行。
 * 展示 MediaPipe Pose 姿态检测 demo。
 */

import React from "react";
import { PoseDetectionDemo } from "../src/cv/demo";

export default function DemoScreen() {
  return <PoseDetectionDemo />;
}
