const EXTERNAL_SEEK_THRESHOLD_SECONDS = 0.8;

export function getExternalSeekTarget(
  externalTime: number,
  internalTime: number,
  explicitSeek = false,
): number | null {
  if (!Number.isFinite(externalTime) || !Number.isFinite(internalTime)) {
    return null;
  }

  const target = Math.max(0, externalTime);
  return explicitSeek || Math.abs(target - internalTime) > EXTERNAL_SEEK_THRESHOLD_SECONDS
    ? target
    : null;
}
