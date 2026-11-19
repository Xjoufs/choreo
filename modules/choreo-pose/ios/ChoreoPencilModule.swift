import ExpoModulesCore
import UIKit

/// Apple Pencil 的双击（Pencil 2 / Pro）和捏一下（Pencil Pro）：把 UIPencilInteraction 挂在当前窗口上，事件转给 JS。
/// 做什么由 JS 决定（编辑页：双击切换「放舞者」，捏一下开关工具面板）；
/// 事件里带上用户在系统设置里选的动作（UIPencilPreferredAction 的原始值，0 = 关闭），JS 据此决定是否响应。
public final class ChoreoPencilModule: Module {
  private var interaction: UIPencilInteraction?
  private let relay = ChoreoPencilRelay()

  public func definition() -> ModuleDefinition {
    Name("ChoreoPencil")

    Events("onPencilTap", "onPencilSqueeze")

    OnStartObserving {
      DispatchQueue.main.async {
        self.attach()
      }
    }

    OnStopObserving {
      DispatchQueue.main.async {
        self.detach()
      }
    }
  }

  private func attach() {
    guard interaction == nil, let window = Self.activeWindow() else {
      return
    }
    relay.onTap = { [weak self] action in
      self?.sendEvent("onPencilTap", ["preferredAction": action])
    }
    relay.onSqueeze = { [weak self] action in
      self?.sendEvent("onPencilSqueeze", ["preferredAction": action])
    }
    let pencil = UIPencilInteraction()
    pencil.delegate = relay
    window.addInteraction(pencil)
    interaction = pencil
  }

  private func detach() {
    guard let pencil = interaction else {
      return
    }
    pencil.view?.removeInteraction(pencil)
    interaction = nil
  }

  private static func activeWindow() -> UIWindow? {
    let windows = UIApplication.shared.connectedScenes
      .compactMap { $0 as? UIWindowScene }
      .flatMap { $0.windows }
    return windows.first { $0.isKeyWindow } ?? windows.first
  }
}

/// UIPencilInteractionDelegate 要求 NSObject，Module 不是，所以单独一个转发对象。
final class ChoreoPencilRelay: NSObject, UIPencilInteractionDelegate {
  var onTap: ((Int) -> Void)?
  var onSqueeze: ((Int) -> Void)?

  // iPadOS 12.1–17.4 的双击回调；17.5 起系统改调下面带 Tap 的版本（JS 侧对 250 ms 内的重复也会去重）。
  func pencilInteractionDidTap(_ interaction: UIPencilInteraction) {
    onTap?(UIPencilInteraction.preferredTapAction.rawValue)
  }

  @available(iOS 17.5, *)
  func pencilInteraction(_ interaction: UIPencilInteraction, didReceiveTap tap: UIPencilInteraction.Tap) {
    onTap?(UIPencilInteraction.preferredTapAction.rawValue)
  }

  @available(iOS 17.5, *)
  func pencilInteraction(_ interaction: UIPencilInteraction, didReceiveSqueeze squeeze: UIPencilInteraction.Squeeze) {
    guard squeeze.phase == .ended else {
      return
    }
    onSqueeze?(UIPencilInteraction.preferredSqueezeAction.rawValue)
  }
}
