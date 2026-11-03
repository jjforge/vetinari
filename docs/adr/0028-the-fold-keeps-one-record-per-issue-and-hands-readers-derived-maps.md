# The fold keeps one record per issue and hands readers derived maps

Status: recorded in design.md §2.2.

## Context

The reducer (`reduceCampaign`) used to update a dozen parallel per-issue maps and sets as
it folded events, so one event handler had to touch several of them in step. That was
moved to one record per issue while the fold runs. The fold's result still exposes
the per-issue facts as parallel maps (`pruned`, `outcomes`, `titles`, `parkReasons`,
…), derived from the records once at the end. An architecture review flagged those maps
twice as a shallow interface that readers "pick through", and proposed replacing them
with one per-issue view.

## The decision

**Keep the derived maps.** Writes stay local to the per-issue record; readers keep the
maps.

- Nearly every reader outside the fold reads one or two facts across many issues (the
  pruned set, the titles, the merge times). A map per fact is the shape those reads
  want.
- The one reader that needs a whole issue at once is the campaign read, which builds
  each issue's lifecycle. It is already the deep module over the fold, so the
  per-issue view lives there, not on the fold's result.
- Replacing the maps would touch about fifteen readers and their tests. The deletion
  test fails: it moves the picking from the readers into a new view type without
  concentrating anything.

A related proposal was rejected with it: the campaign queue re-admits an answered park
by checking its parked record, not its lifecycle. The record is what the re-admitted
run consumes. A lifecycle check could re-admit an issue whose record was cleared into a
run with no answer to give it.

## Consequences

- The fold's per-issue state is written in one place and read through maps. An
  architecture review should not re-suggest collapsing the maps unless readers start
  needing several facts per issue outside the campaign read.
- A new per-issue fact is added to the record, and to `issueFieldsOf` only if a reader
  needs it.
