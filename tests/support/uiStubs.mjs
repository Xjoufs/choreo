// 公共界面组件（src/components/ui、src/components/motion）在测试里的替身，所有宿主共用。
// 动效只是呈现：测试里「出现」就是已经出现、「收起」就是已经不在，不等时间。
// 没有 hook 的公共组件（Button、IconButton、Chip……）不用替身，直接执行真实代码，
// 这样测试点到的就是用户点到的那个按钮。宿主只要按 HOOKLESS_UI 把它们展开。

/** 不带 hook、可以直接调用展开的组件名（含下面的替身）。 */
export const HOOKLESS_UI = new Set([
  "Button", "ButtonRow", "IconButton", "Chip", "Notice", "ScreenHeader", "SegmentedControl", "SheetActions",
  "Presence", "Toast", "BottomSheet", "SheetSurface", "PopoverMenu", "SegmentIndicator", "ProgressBar",
]);

const component = (fn) => ({ __esModule: true, default: fn });
const node = (type, props) => ({ type, props });

/** element：宿主的 jsx 函数，让替身产出的节点和其他节点走同一条路。 */
export function uiStubs(element = node) {
  return {
    PressableScale: component("Pressable"),
    FadeInView: component("FadeInView"),
    Presence: component(function Presence({ visible, children, style, testID }) {
      return visible ? element("View", { style, testID, children }) : null;
    }),
    usePresence: { usePresence: (visible) => ({ mounted: visible, progress: { interpolate: ({ outputRange }) => outputRange[1] } }) },
    useReducedMotion: { useReducedMotion: () => false },
    PopIn: component("PopIn"),
    // 底部卡片：开着就是一层 Modal，关了就没有。
    SheetSurface: component(function SheetSurface({ visible, backdropLabel, onRequestClose, dismissOnBackdrop, children }) {
      return visible ? element("Modal", { visible: true, onRequestClose, children: [
        element("Pressable", { accessibilityRole: "button", accessibilityLabel: backdropLabel, onPress: dismissOnBackdrop ? onRequestClose : undefined }),
        children,
      ] }) : null;
    }),
    // 「…」菜单：按钮和菜单项一起摆出来，不模拟开合；点某一项就是点了那一项。
    PopoverMenu: component(function PopoverMenu({ items, accessibilityLabel, header, busy }) {
      return element("View", { children: [
        element("Pressable", { accessibilityRole: "button", accessibilityLabel, accessibilityState: { disabled: Boolean(busy) }, disabled: Boolean(busy), onPress() {} }),
        typeof header === "string" ? element("Text", { children: header }) : header ?? null,
        ...items.map((item) => element("Pressable", { key: item.key, accessibilityRole: item.checked === undefined ? "menuitem" : "switch",
          accessibilityLabel: item.accessibilityLabel ?? item.label, disabled: item.disabled ?? false,
          accessibilityState: { disabled: item.disabled ?? false, ...(item.checked === undefined ? {} : { checked: item.checked }) },
          onPress: item.onPress, children: element("Text", { children: item.label }) })),
      ] });
    }),
    haptics: { hapticLight() {}, hapticSelect() {}, hapticSuccess() {}, hapticWarning() {} },
    SegmentIndicator: component(function SegmentIndicator() { return null; }),
    ProgressBar: component(function ProgressBar(props) { return element("ProgressBar", props); }),
    Toast: component(function Toast({ visible, message, actionLabel, onAction, testID }) {
      return visible ? element("View", { testID, accessibilityRole: "alert", children: [
        element("Text", { children: message }),
        actionLabel && onAction ? element("Pressable", { accessibilityRole: "button", accessibilityLabel: actionLabel, onPress: onAction, children: element("Text", { children: actionLabel }) }) : null,
      ] }) : null;
    }),
  };
}

/** react-native 的 Animated / Easing 替身：动画立即到终点。组件自己直接用 Animated 时放进宿主的 react-native 替身里。 */
export function animatedStub() {
  class Value {
    constructor(value) { this.value = value; }
    setValue(value) { this.value = value; }
    stopAnimation(done) { done?.(this.value); }
    addListener() { return "0"; }
    removeListener() {}
    removeAllListeners() {}
    interpolate({ inputRange, outputRange }) {
      const at = inputRange.findIndex((input) => this.value <= input);
      return outputRange[at < 0 ? outputRange.length - 1 : at];
    }
  }
  const run = (apply) => ({ start(done) { apply(); done?.({ finished: true }); }, stop() {}, reset() {} });
  const to = (value, config) => run(() => value.setValue(config.toValue));
  const each = (animations) => run(() => animations.forEach((animation) => animation.start()));
  return {
    Animated: {
      Value, View: "Animated.View", Text: "Animated.Text", Image: "Animated.Image",
      timing: to, spring: to, parallel: each, sequence: each, stagger: (_, animations) => each(animations), delay: () => run(() => {}), loop: (animation) => animation,
      createAnimatedComponent: (inner) => inner, event: () => () => {},
      add: (a) => a, multiply: (a) => a, subtract: (a) => a,
    },
    Easing: { bezier: () => (t) => t, linear: (t) => t, out: (f) => f, in: (f) => f, inOut: (f) => f, cubic: (t) => t, quad: (t) => t, ease: (t) => t },
  };
}
