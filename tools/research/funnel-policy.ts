import path from 'node:path';

type Policy = {
  mandatoryOriginalVideo: string;
  authorizedCaseDirectory?: string;
  cases: Array<{ id: string; partition: string }>;
};

export function authorizeCase(policy: Policy, id: string, options: { sealed?: boolean; frozenSha256?: string } = {}) {
  if (id === path.basename(policy.mandatoryOriginalVideo).replace(/\.[^.]+$/, '')) return 'development';
  const entry = policy.cases.find(item => item.id === id);
  if (!entry) throw new Error(`Case ${id} not in policy`);
  if (entry.partition === 'sealed') {
    if (!options.sealed || !/^[a-f0-9]{64}$/i.test(options.frozenSha256 ?? '')) {
      throw new Error(`Case ${id} is sealed; explicit --sealed and frozen SHA-256 required`);
    }
    throw new Error(`Sealed inputs are forbidden in research step 0: ${id}`);
  }
  if (entry.partition !== 'development') throw new Error(`Unknown partition: ${entry.partition}`);
  return entry.partition;
}

export function authorizePath(policy: Policy, id: string, inputPath: string) {
  authorizeCase(policy, id);
  const parts = inputPath.replaceAll('\\', '/').toLowerCase().split('/');
  if (parts.some(part => /^(groundtruth(?:-.*)?|labels(?:\..*)?)$/.test(part))) {
    throw new Error('Runtime inputs cannot include ground truth');
  }
  for (const entry of policy.cases) {
    const pattern = new RegExp(`^${entry.id.toLowerCase()}(?:$|[._-])`);
    const groupingDirectory = policy.authorizedCaseDirectory?.replaceAll('\\', '/').split('/').at(-1)?.toLowerCase();
    if (!parts.some(part => part !== groupingDirectory && pattern.test(part))) continue;
    if (entry.partition === 'sealed') throw new Error(`Path references sealed case: ${entry.id}`);
    if (entry.id !== id) throw new Error(`Path references different case: ${entry.id}`);
  }
  return inputPath;
}
