#import <Foundation/Foundation.h>
#import <React/RCTConstants.h>

/**
 * 打开 React Native 的 W3C Pointer Events（iOS 上默认关闭）。打开后 JS 的 onPointerDown / onPointerMove 等
 * 带 pointerType，编辑舞台才能分清 Apple Pencil（"pen"）、手指（"touch"）和触控板 / 鼠标（"mouse"），
 * 并收到 Pencil 悬停（iPadOS 16.1+、支持悬停的 iPad 与笔）。
 * 这个开关必须在第一个 React 根视图建立触摸处理之前设好，所以放在 +load（App 启动加载这个库时就执行）。
 * 只多派发了 pointer 事件，原有的触摸事件、按钮和手势不变；没有监听 pointer 事件的视图不受影响。
 */
@interface ChoreoPointerEvents : NSObject
@end

@implementation ChoreoPointerEvents

+ (void)load
{
  RCTSetDispatchW3CPointerEvents(YES);
}

@end
