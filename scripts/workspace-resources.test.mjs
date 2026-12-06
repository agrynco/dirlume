import assert from "node:assert/strict";
import { test } from "node:test";
import { workspaceResources } from "../src/workspaceResources.ts";

test("remote documents and comparison windows independently retain a departed connection", () => {
  const file = { name: "note", place: { kind: "ssh", id: 3 } };
  const pane = { place: null, history: [] };
  const owners = { panes: { left: pane, right: pane }, connections: { left: null, right: null }, documents: [{ file }], comparisons: [{ left: file, right: file }] };
  assert.deepEqual([...workspaceResources(owners).keys()], ["ssh:3"]);
  assert.ok(workspaceResources({ ...owners, documents: [] }).has("ssh:3"));
  assert.ok(workspaceResources({ ...owners, comparisons: [] }).has("ssh:3"));
  assert.equal(workspaceResources({ ...owners, comparisons: [], documents: [] }).size, 0);
});

test("each live folder comparison retains its own remote folders", () => {
  const pane = { place: null, history: [] };
  const first = { left: { kind: "ssh", id: 3 }, right: { kind: "ftp", id: 4 } };
  const second = { left: first.left, right: { kind: "ssh", id: 5 } };
  const owners = { panes: { left: pane, right: pane }, connections: { left: null, right: null }, documents: [], comparisons: [] };
  assert.deepEqual([...workspaceResources({ ...owners, folderComparisons: [first, second] }).keys()], ["ssh:3", "ftp:4", "ssh:5"]);
  assert.deepEqual([...workspaceResources({ ...owners, folderComparisons: [second] }).keys()], ["ssh:3", "ssh:5"]);
});
