# T-030 Handoff — 修复视频无法上传（动态 import → 静态 import）

## 任务摘要
将 `src/hooks/useVideoPicker.ts` 中的 `await import("expo-image-picker")` 动态 import 替换为静态顶部 import，解决 Metro 打包不稳定导致的 Expo Go 真机无法唤起系统视频选择器的问题。

## 修改的文件

### `src/hooks/useVideoPicker.ts`
- **添加静态 import**：`import { Platform } from "react-native"` 和 `import * as ImagePicker from "expo-image-picker"` 移至文件顶部
- **移除动态 import**：`checkPickerAvailability()` 和 `pickVideo()` 中不再有 `await import("expo-image-picker")`
- **Web 降级**：`checkPickerAvailability()` 开头增加 `if (Platform.OS === "web")` 判断，直接返回 `false`
- **保留不变**：`PickVideoResult` 联合类型、`UseVideoPickerResult` 接口、`isLoading`、`_pickerAvailable` 缓存、权限请求流程、返回值结构

## 证据
- TypeScript 类型检查通过（`npx tsc --noEmit` 零错误）
- 文件中不再有任何 `await import(...)` 调用
- 顶部静态 import 已生效

## 风险
- 无。静态 import 是 Metro 推荐的方式，与动态 import 行为一致
- 如果 `expo-image-picker` 未安装在项目中，静态 import 会在模块解析时立即报错（而非运行时），这是正面的早期失败行为

## 下一个节点
- 验收测试：在 Expo Go 真机上验证视频选择器可正常唤起
- 回归测试：验证 Web 端 `Platform.OS === "web"` 降级逻辑正常工作，返回 `unsupported`
