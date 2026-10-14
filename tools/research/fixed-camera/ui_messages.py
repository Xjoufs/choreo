"""Actionable user-facing errors; internal diagnostics stay in execution logs."""
import re


def explain_error(error):
    text = str(error)
    messages = {
        'Unknown tracklet':'尚未选择有效短轨迹；请在②分配轨迹列表中重新选择一条。',
        'Unknown detection ID on this source frame':'当前帧尚未选择有效候选；请点击画面中的人物框，或使用手动拖框补框。',
        'Select this main dancer on the setup frame first':'该主舞编号还没有选人；请回到①选人，在画面中选定该编号。',
        'All main dancers must be selected on the same setup frame':'所有主舞须在同一选人帧确定；请回到已有主舞的选人帧再点击，或先取消原选择。',
        'Main dancer ID must be 1..15':'主舞编号必须是 1–15 的整数；请修改上方主舞 ID。',
        'Invalid box coordinates':'人物框坐标无效；请在画面内重新拖出有宽度和高度的框。',
        'Box must be inside the source frame':'人物框必须完整位于画面内；请重新拖出有宽度和高度的框。',
        'Unknown source frame':'帧号不在视频范围内；请根据画面下方的首尾帧号修改范围。',
        'Split must leave detections on both sides':'当前位置不能切开轨迹；请移动到该轨迹中间有检测的帧再切开。',
        'Seed must match an explicit setup selection within +/-2 seconds':'该轨迹不能作为此主舞的种子；请回到选人帧附近，选择与人物框匹配的短轨迹。',
        'Every source frame needs explicit human review before formal export':'还不能正式导出：有源帧未人工复核；请回到③逐段确认，观看并确认全部帧后再导出。',
        'Select main dancers and a valid review range first':'尚未选定主舞或帧范围无效；请先完成①选人，再修改③中的起止帧。',
        'Draft belongs to a different bundle':'这份草稿不属于当前候选包；请重开当前视频对应的草稿。',
        'Draft belongs to a different video':'这份草稿属于另一段视频；请重开当前视频对应的草稿。',
        'DENY_SEALED':'该素材处于封存状态，工具未打开画面；请返回当前允许标注的开发素材。',
        'DENY_OUT_OF_SCOPE':'该素材不在当前研究范围内；请打开已登记且允许标注的素材。',
        'HOLD_PILOT_CONFIRMATION':'该素材尚未开放标注；请先完成当前试点确认。'}
    if text in messages:
        return messages[text]
    missing = re.fullmatch(r'Frame (\d+): main dancer (\d+) needs one box or explicit visibility state',text)
    if missing:
        frame,dancer = missing.groups()
        return f'第 {frame} 帧的 {dancer} 号主舞尚缺唯一人物框或可见性状态；请跳到该帧补框，或标记遮挡、出画、不可判定。'
    conflict = re.fullmatch(r'Frame (\d+): one detection has conflicting truth assignments',text)
    if conflict:
        return f'第 {conflict.group(1)} 帧同一检测被重复分配；请删除冲突草稿并重新分配。'
    if 'invalid literal for int' in text or 'expected floating-point' in text:
        return '编号或帧号不是有效数字；请检查主舞 ID、人数 K 和起止帧，输入范围内的整数。'
    if any('\u4e00' <= char <= '\u9fff' for char in text):
        return text if '请' in text else text+' 请检查当前选择后重试。'
    if isinstance(error,OSError):
        return '文件无法读取或写入；请确认候选包仍在原位置、保存目录可写，再重试。'
    return '操作未完成，数据或候选包校验失败；请重新选择当前视频对应的候选包或草稿，不要更改原始素材。'
