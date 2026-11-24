import type { ChoreographyAction } from "../state/ChoreographyContext";
import { createLocalProjectIdentity } from "../state/projectIdentity";
import type { EditorState, VideoError, VideoInfo, VideoStatus } from "../types";
import type { DanceProjectFile } from "../types/project";
import type { Formation } from "../types/formation";
import { tx } from "../i18n/tx";

interface ProjectRestoreOptions {
  projectId?: string;
  videoInfo: VideoInfo | null;
  videoStatus: VideoStatus;
  /** Carried into RESTORE_PROJECT_DATA so callers do not need a second SET_VIDEO_ERROR dispatch. */
  videoError?: VideoError;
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
      isSaved: Boolean(options.projectId),
      projectCreatedAt: options.projectId ? file.createdAt ?? identity.projectCreatedAt : identity.projectCreatedAt,
      project: {
        title: file.project.title ?? tx("未命名编舞"),
        bpm: file.project.bpm ?? 120,
        timeSignature: file.project.timeSignature ?? "4/4",
      },
      beatMarkers: saved?.beatMarkers ?? [],
      videoInfo: options.videoInfo,
      videoMetadata: file.video ?? null,
      videoStatus: options.videoStatus,
      videoError: options.videoError,
      calibration: file.calibration ?? null,
      confirmedIds: saved?.confirmedIds ?? [],
      correctionPointsMap: saved?.correctionPointsMap ?? {},
      correctedPathsMap: saved?.correctedPathsMap ?? {},
      formations,
      formationMarkers: file.formationMarkers ?? [],
      autoAnalysis: file.autoAnalysis ?? null,
      analysisPreview: file.analysisPreview ?? null,
      reviewSource: file.reviewSource ?? "current",
      formationTransitions: file.formationTransitions ?? [],
      selectedFormationId: formations[0]?.formationId ?? null,
    },
    editor: {
      beat: saved?.lastBeat ?? 32,
      segment: saved?.lastSegment ?? "Stage",
      selectedId: saved?.selectedId ?? 4,
      editMode: saved?.editMode ?? "Select",
      pathStrength: saved?.pathStrength ?? 80,
      visible: saved?.visible ?? true,
      solo: saved?.solo ?? false,
      currentTime: saved?.currentTime ?? 0,
      playbackSpeed: saved?.playbackSpeed ?? 1,
      isPlaying: false,
      selectedPointIndex: null,
    },
  };
}

export function createEditableProject(kind: "demo" | "manual") {
  const formation: Formation = {
    formationId: `formation_${createLocalProjectIdentity().projectId}`,
    name: kind === "demo" ? tx("手工示例队形") : tx("队形 1"),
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
      title: kind === "demo" ? tx("群舞队形练习") : tx("未命名编舞"),
      bpm: 120,
      timeSignature: "4/4",
      dancerCount: formation.dancers.length,
    },
    formations: [formation],
  }, { videoInfo: null, videoStatus: "none" });
}
