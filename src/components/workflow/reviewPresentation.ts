export function toggleExpandedPreviewFormation(
  currentFormationId: string | null,
  nextFormationId: string,
): string | null {
  return currentFormationId === nextFormationId ? null : nextFormationId;
}
