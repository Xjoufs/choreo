export function createLocalProjectIdentity() {
  return {
    projectId: `proj_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`,
    projectCreatedAt: new Date().toISOString(),
  };
}
