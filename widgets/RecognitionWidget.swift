import ActivityKit
import SwiftUI
import WidgetKit

private typealias ScanContext = ActivityViewContext<RecognitionAttributes>

private struct Status {
  let title: String
  let symbol: String
  let tint: Color
  let percent: Int?

  init(_ context: ScanContext) {
    let zh = Locale.preferredLanguages.first?.hasPrefix("zh") ?? false
    let phase = context.isStale ? "stale" : context.state.phase
    percent = context.state.percentage
    switch phase {
    case "detecting":
      title = zh ? "正在检测舞者" : "Finding dancers"
      symbol = "viewfinder"
    case "preparing":
      title = zh ? "正在准备点名画面" : "Preparing frames"
      symbol = "photo.on.rectangle"
    case "checking":
      title = zh ? "正在核对编号" : "Checking numbers"
      symbol = "person.2"
    case "identifying":
      title = zh ? "正在识别舞者和队形" : "Matching dancers and formations"
      symbol = "person.3.sequence"
    case "finished":
      title = zh ? "识别完成，点按查看" : "Analysis complete. Tap to view"
      symbol = "checkmark.circle.fill"
    case "waiting":
      title = zh ? "等待确认，点按继续" : "Tap to continue"
      symbol = "hand.tap"
    case "paused", "stale":
      if context.state.percentage != nil {
        title = zh ? "上次检测进度，点按返回" : "Last scan progress. Tap to return"
      } else {
        title = zh ? "回到应用查看进度" : "Open the app for progress"
      }
      symbol = "pause.circle"
    case "failed":
      title = zh ? "识别未完成，点按查看" : "Analysis failed. Tap for details"
      symbol = "exclamationmark.circle"
    default:
      title = zh ? "识别中断，点按返回" : "Analysis interrupted. Tap to return"
      symbol = "exclamationmark.circle"
    }
    if phase == "finished" { tint = .mint }
    else if ["paused", "stale", "failed", "interrupted", "waiting"].contains(phase) { tint = .orange }
    else { tint = Color(red: 0.38, green: 0.72, blue: 1) }
  }
}

private struct Readout: View {
  let status: Status
  var body: some View {
    if let percent = status.percent {
      Text("\(percent)%").font(.caption.bold()).monospacedDigit().lineLimit(1).minimumScaleFactor(0.75)
        .foregroundStyle(status.tint)
    } else {
      Image(systemName: status.symbol).foregroundStyle(status.tint).accessibilityLabel(Text(status.title))
    }
  }
}

private struct ScanPanel: View {
  let status: Status
  var body: some View {
    VStack(alignment: .leading, spacing: 10) {
      HStack(spacing: 12) {
        Image(systemName: status.symbol).font(.title2).foregroundStyle(status.tint)
        VStack(alignment: .leading, spacing: 3) {
          Text("ChoreoStage").font(.caption.weight(.medium)).foregroundStyle(.white.opacity(0.72))
          Text(status.title).font(.headline).lineLimit(2).minimumScaleFactor(0.8)
        }
        Spacer(minLength: 0)
        if status.percent != nil { Readout(status: status) }
      }
      if let percent = status.percent {
        ProgressView(value: Double(percent), total: 100).tint(status.tint)
      }
    }.foregroundStyle(.white).accessibilityElement(children: .combine)
  }
}

@main
struct RecognitionWidget: Widget {
  var body: some WidgetConfiguration {
    ActivityConfiguration(for: RecognitionAttributes.self) { context in
      ScanPanel(status: Status(context)).padding(16)
        .activityBackgroundTint(Color(red: 0.05, green: 0.07, blue: 0.12))
        .activitySystemActionForegroundColor(.white)
    } dynamicIsland: { context in
      let status = Status(context)
      return DynamicIsland {
        DynamicIslandExpandedRegion(.bottom) {
          ScanPanel(status: status).padding(.horizontal, 6)
        }
      } compactLeading: {
        Image(systemName: "figure.dance").foregroundStyle(status.tint)
      } compactTrailing: {
        Readout(status: status)
      } minimal: {
        Image(systemName: status.symbol).foregroundStyle(status.tint).accessibilityLabel(Text(status.title))
      }.keylineTint(status.tint)
    }
  }
}
