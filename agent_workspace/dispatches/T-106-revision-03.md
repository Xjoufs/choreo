# T-106 External AI Revision Packet 03

## Objective

Replace the invalid hybrid Markdown/YAML Worker handoff with valid structured
YAML. Do not modify product code, tests, scripts, package files, or governance
state.

## Allowed write scope

- Replace only `agent_workspace/handoffs/T-106-worker.yaml`.

## Forbidden changes

- Do not modify any other file.
- Do not commit, push, reset, revert, or reformat product code.
- Do not add Markdown headings or Markdown tables outside YAML scalar values.

## Required YAML structure

The file must parse to this shape:

```yaml
task_id: T-106
node: worker
role: Worker
status: success
summary: >-
  One concise truthful summary.
input_files_read:
  - path/to/file
files_changed:
  - path/to/changed/file
evidence:
  - "command: exit 0"
errors: []
risks:
  - One evidence limitation.
next_node: tester
needs_human: false
human_question: ""
```

Include the four changed product/test/checker files and the exact commands
already rerun for revision 02. Do not claim Swift compilation or iPhone
execution.

## Required verification

```powershell
node -e "const fs=require('fs'),yaml=require('js-yaml'); const h=yaml.load(fs.readFileSync('agent_workspace/handoffs/T-106-worker.yaml','utf8')); if(h.task_id!=='T-106'||h.node!=='worker'||h.role!=='Worker'||h.status!=='success'||h.next_node!=='tester'||!Array.isArray(h.files_changed)||!h.files_changed.length||!Array.isArray(h.evidence)||!h.evidence.length) process.exit(1); console.log('T-106 Worker handoff OK')"
git diff --check -- agent_workspace/handoffs/T-106-worker.yaml
```

## Delivery

After both commands exit 0, report only that the handoff was corrected. Do not
change or rerun product implementation.

