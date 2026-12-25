import { Feather } from "@expo/vector-icons";
import { useEffect, useRef, useState } from "react";
import { Pressable, StyleSheet, Text, TextInput, type TextStyle } from "react-native";

import { STUDIO_COLORS, STUDIO_SPACE } from "../../constants/theme";
import { tx } from "../../i18n/tx";
import { useChoreography } from "../../state/useChoreography";
import { displayProjectTitle } from "../../text/displayNames";

interface ProjectTitleEdit {
  title: string;
  /** 正在改的那几个字；没在改是 null。 */
  draft: string | null;
  begin: () => void;
  change: (text: string) => void;
  /** 把写好的名字存下来（没在改就什么都不做）。离开页面前也要调一次：直接点返回时输入框不一定先失焦。 */
  save: () => void;
  /**
   * 存下名字再离开这一页。名字真的改了就等一拍再走：回作品库时存盘的是下面的向导页，它读的是自己上一次渲染时的作品，
   * 不等的话存的是旧名字，看着像没改上。等的这一拍里再点一次不重复走。
   */
  saveThen: (leave: () => void) => void;
}

/**
 * 作品名就地改：点标题变成输入框，回车或点别处保存；空名字不保存（reducer 里拦）。
 * 检查编号页、一览、改队形页共用。以前只有检查编号页能改，手工作品平常走不到那一页（盲审第七轮 2.16 / 4.4）。
 */
export function useProjectTitleEdit(): ProjectTitleEdit {
  const { state, dispatch } = useChoreography();
  const [draft, setDraft] = useState<string | null>(null);
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const title = state.choreography.title;
  const leaving = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (leaving.current) clearTimeout(leaving.current); }, []);
  /** 返回名字是不是真的改了。 */
  const save = (): boolean => {
    const text = draftRef.current;
    if (text === null) return false;
    draftRef.current = null;
    setDraft(null);
    // 框里写的是标题上的样子（默认名在英文界面里是英文）：没改过就不存，不然「Untitled piece」成了用户起的名字。
    if (text.trim() === displayProjectTitle(title)) return false;
    dispatch({ type: "RENAME_PROJECT", payload: text });
    return text.trim() !== "" && text !== title;
  };
  // 不经过这一页的返回键就走了（返回手势、浏览器后退）：写了一半的名字也算数。
  const saveRef = useRef(save);
  saveRef.current = save;
  useEffect(() => () => { saveRef.current(); }, []);
  return {
    title,
    draft,
    begin: () => setDraft(displayProjectTitle(title)),
    change: setDraft,
    save: () => { save(); },
    saveThen: (leave) => {
      if (leaving.current) return;
      if (!save()) { leave(); return; }
      leaving.current = setTimeout(() => { leaving.current = null; leave(); }, 0);
    },
  };
}

/** 居中的标题在 56 高的标题栏里只有 30 高（下面还有一行保存状态）：点的范围补满整条标题栏。 */
const CENTERED_HIT_SLOP = { top: 4, bottom: 22 };

export default function ProjectTitle({ edit, fontSize = 17, centered = false }: { edit: ProjectTitleEdit; fontSize?: number; centered?: boolean }) {
  const text: TextStyle = { fontSize, textAlign: centered ? "center" : "left" };
  return edit.draft === null ? (
    <Pressable accessibilityRole="button" accessibilityLabel={tx("修改作品名称")} accessibilityHint={displayProjectTitle(edit.title)} hitSlop={centered ? CENTERED_HIT_SLOP : undefined}
      style={({ pressed }) => [styles.button, centered ? styles.centered : styles.fill, pressed && styles.pressed]} onPress={edit.begin}>
      <Text numberOfLines={1} style={[styles.title, text]}>{displayProjectTitle(edit.title)}</Text>
      <Feather name="edit-2" size={13} color={STUDIO_COLORS.muted} />
    </Pressable>
  ) : (
    <TextInput accessibilityLabel={tx("作品名称")} style={[styles.input, centered ? styles.inputCentered : styles.fill, text]} value={edit.draft} maxLength={40}
      autoFocus selectTextOnFocus returnKeyType="done" placeholder={tx("作品名称")} placeholderTextColor={STUDIO_COLORS.muted}
      onChangeText={edit.change} onSubmitEditing={edit.save} onBlur={edit.save} />
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  button: { minHeight: 44, flexDirection: "row", alignItems: "center", gap: 6 },
  centered: { alignSelf: "stretch", justifyContent: "center", minHeight: 30 },
  title: { flexShrink: 1, color: STUDIO_COLORS.text, fontWeight: "800" },
  // 平板上不拉满一整行：名字最多 40 个字。
  input: { minHeight: 44, maxWidth: 420, paddingHorizontal: STUDIO_SPACE.sm, color: STUDIO_COLORS.text, fontWeight: "800", borderRadius: 10, borderWidth: 1, borderColor: STUDIO_COLORS.accent },
  inputCentered: { alignSelf: "center", width: "100%" },
  pressed: { opacity: 0.7 },
});
