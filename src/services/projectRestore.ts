import type { ChoreographyAction } from "../state/ChoreographyContext";
import { createLocalProjectIdentity } from "../state/projectIdentity";
import { DEFAULT_PROJECT_TITLE, DEMO_PROJECT_TITLE } from "../state/projectDraft";
import type { EditorState, VideoError, VideoInfo, VideoStatus } from "../types";
import type { DanceProjectFile } from "../types/project";
import type { Formation } from "../types/formation";
import { tx } from "../i18n/tx";

export interface ProjectRestoreOptions {
  projectId?: string;
  videoInfo: VideoInfo | null;
  videoStatus: VideoStatus;
  /** Carried into RESTORE_PROJECT_DATA so callers do not need a second SET_VIDEO_ERROR dispatch. */
  videoError?: VideoError;
  /** Explicitly control initial saved flag (defaults to Boolean(projectId)). */
  isSaved?: boolean;
  /** Mark restored draft as an unsaved demo template that forks on first edit save. */
  isDemo?: boolean;
}

export function projectFileToRestoreData(
  file: Pick<DanceProjectFile, "project"> & Partial<Omit<DanceProjectFile, "project">>,
  options: ProjectRestoreOptions,
): {
  choreography: Extract<ChoreographyAction, { type: "RESTORE_PROJECT_DATA" }>["payload"];
  editor: EditorState;
} {
  const identity = createLocalProjectIdentity();
  const saved = file.editor;
  const formations = file.formations ?? [];
  return {
    choreography: {
      projectId: options.projectId ?? identity.projectId,
      isSaved: options.isSaved ?? Boolean(options.projectId),
      isDemo: options.isDemo === true,
      projectCreatedAt: options.projectId ? file.createdAt ?? identity.projectCreatedAt : identity.projectCreatedAt,
      project: { title: file.project.title ?? tx("未命名编舞") },
      videoInfo: options.videoInfo,
      videoMetadata: file.video ?? null,
      videoStatus: options.videoStatus,
      videoError: options.videoError,
      calibration: file.calibration ?? null,
      formations,
      autoAnalysis: file.autoAnalysis ?? null,
      analysisPreview: file.analysisPreview ?? null,
      reviewSource: file.reviewSource ?? "current",
      formationTransitions: file.formationTransitions ?? [],
      selectedFormationId: formations[0]?.formationId ?? null,
    },
    editor: {
      currentTime: saved?.currentTime ?? 0,
      playbackSpeed: saved?.playbackSpeed ?? 1,
      isPlaying: false,
    },
  };
}

export function createEditableProject(kind: "demo" | "manual") {
  const formation: Formation = {
    formationId: `formation_${createLocalProjectIdentity().projectId}`,
    name: kind === "demo" ? "手工示例队形" : "队形 1",
    videoTime: 0,
    dancers: kind === "demo" ? Array.from({ length: 6 }, (_, index) => ({
      id: index + 1,
      name: String(index + 1),
      x: 25 + (index % 3) * 25,
      y: index < 3 ? 35 : 65,
    })) : [],
    isAIGenerated: false,
    isManuallyEdited: true,
  };
  return projectFileToRestoreData({
    project: {
      title: kind === "demo" ? DEMO_PROJECT_TITLE : DEFAULT_PROJECT_TITLE,
      bpm: 120,
      timeSignature: "4/4",
      dancerCount: formation.dancers.length,
    },
    formations: [formation],
  }, {
    videoInfo: null,
    videoStatus: "none",
    isSaved: kind === "demo",
    isDemo: kind === "demo",
  });
}
