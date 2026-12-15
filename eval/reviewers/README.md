# Code reviewers (code sweep)

One file per reviewer: front matter `scope` (paths the reviewer may read) and the prompt body. A reviewer reads only
files in its scope, starts from the grep commands in its body, and stops at its tool-call cap. Full method:
`docs/persona-sweep.md`. Pass a narrower area when you run one (e.g. "copy reviewer, public/views/research*").
