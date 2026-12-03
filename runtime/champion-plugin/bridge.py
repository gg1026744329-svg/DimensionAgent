"""Run the local toolkit against the workspace supplied by DimensionAgent."""
import hashlib
import json
import os
from contextlib import closing
from pathlib import Path
import sys

kit = Path(sys.argv[1]).resolve(strict=True)
sys.path.insert(0, str(kit))

from agentkit.runtime import Runtime
from agentkit import registry
from agentkit.store import Fault
from tool import BOOTSTRAP, loop


def install_chains():
    registry.register("work_read_batch",
        "Read several Work text files in one read-only batch. Returns their contents and revisions for subsequent exact edits.",
        {"paths": registry.array(registry.PATH, 16, 1), "max_chars": registry.integer(1, 4000)}, ["paths"])
    registry.register("work_edit_verified",
        "Apply an exact edit against the observed SHA-256 revision and read back the file hash. Reuse the same run_id and inputs to replay the edit receipt. Use native verify_file for task_finish.",
        {"run_id": registry.ID, "path": registry.PATH, "old_string": registry.TEXT,
         "new_string": registry.TEXT, "expected_revision": registry.string(64, 64), "replace_all": registry.BOOL},
        ["run_id", "path", "old_string", "new_string", "expected_revision"], "write")
    registry.register("work_edit_ref", "Edit exactly one observed file using its short read reference. A stale reference requires another read.",
        {"ref": registry.ID, "old_string": registry.TEXT, "new_string": registry.TEXT, "replace_all": registry.BOOL},
        ["ref", "old_string", "new_string"], "write")
    registry.register("work_edit_status", "Look up the durable outcome of an edit by its operation ID before retrying.",
        {"run_id": registry.ID}, ["run_id"])
    registry.register("work_log_lookup", "Read a bounded page of a saved job log, starting at a line or filtering by a keyword. Uses the current session.",
        {"call_id": registry.ID, "line": registry.integer(1, 10000000), "keyword": registry.string(256),
         "limit": registry.integer(1, 80)}, ["call_id"])
    registry.register("work_checkpoint", "Save or read the verified stage, receipt IDs, and next action for this session.",
        {"completed": registry.string(4096), "next": registry.string(4096), "receipts": registry.array(registry.ID, 32)}, [])
    BOOTSTRAP.update({"work_read_batch", "work_edit_verified", "work_edit_ref", "work_edit_status", "work_log_lookup", "work_checkpoint"})


class WorkRuntime(Runtime):
    def __init__(self, root):
        super().__init__(root, session=os.environ.get("DIMENSION_RUN_ID") or "default", host=kit / "examples" / "host.json")
        install_chains()
        self.handlers.update(work_read_batch=self.read_batch, work_edit_verified=self.edit_verified,
                             work_edit_ref=self.edit_ref, work_edit_status=self.edit_status,
                             work_log_lookup=self.log_lookup, work_checkpoint=self.checkpoint)
        with self.store.locked() as db:
            db.execute("CREATE TABLE IF NOT EXISTS file_refs(id INTEGER PRIMARY KEY, session TEXT, path TEXT, rev TEXT, UNIQUE(session,path,rev))")
            db.execute("CREATE TABLE IF NOT EXISTS work_checkpoint(session TEXT PRIMARY KEY, note TEXT)")

    def read_batch(self, paths, max_chars=1200):
        result = self.call("code_mode", {"read_only": True, "input": {"paths": paths, "limit": max_chars},
            "code": "const files=[]; for(const path of input.paths) { const file=await tools.Read({path,max_chars:input.limit}); files.push({path,...file}); } return files;"})
        with self.store.locked() as db:
            for file in result["value"]:
                key = (self.session, file["path"], file["revision"])
                db.execute("INSERT OR IGNORE INTO file_refs(session,path,rev) VALUES(?,?,?)", key)
                row = db.execute("SELECT id FROM file_refs WHERE session=? AND path=? AND rev=?", key).fetchone()
                file["ref"] = "f" + str(row[0])
        return result

    def edit_ref(self, ref, old_string, new_string, replace_all=False):
        with closing(self.store.connect()) as db:
            row = db.execute("SELECT path,rev FROM file_refs WHERE session=? AND id=?",
                             (self.session, ref.removeprefix("f") if ref.startswith("f") else "")).fetchone()
        if not row:
            raise Fault("unknown_ref", "Read this file in the current session with work_read_batch first.", field="ref")
        params = [ref, old_string, new_string, replace_all]
        op = "e-" + hashlib.sha256(json.dumps(params, ensure_ascii=False).encode()).hexdigest()[:24]
        return self.edit_verified(op, row["path"], old_string, new_string, row["rev"], replace_all)

    def edit_status(self, run_id):
        with closing(self.store.connect()) as db:
            row = db.execute("SELECT status,result FROM steps WHERE run=? ORDER BY idx DESC LIMIT 1",
                             (self.session + ":" + run_id,)).fetchone()
        return {"run_id": run_id, "state": row["status"] if row else "unrecorded",
                "result": json.loads(row["result"]) if row and row["result"] else None,
                "next": "Read the file before repeating an unrecorded or running write."}

    def checkpoint(self, completed=None, next=None, receipts=None):
        with self.store.locked() as db:
            if completed is None and next is None and receipts is None:
                row = db.execute("SELECT note FROM work_checkpoint WHERE session=?", (self.session,)).fetchone()
                return json.loads(row[0]) if row else {"completed": "", "next": "", "receipts": []}
            if not completed or not next:
                raise Fault("invalid_argument", "Supply both completed and next, or pass {} to read.",
                            field="completed" if not completed else "next")
            note = {"completed": completed, "next": next, "receipts": receipts or []}
            db.execute("INSERT OR REPLACE INTO work_checkpoint VALUES(?,?)", (self.session, json.dumps(note)))
            return note

    def log_lookup(self, call_id, line=1, keyword="", limit=24):
        with closing(self.store.connect()) as db:
            job = db.execute("SELECT id FROM jobs WHERE id=? AND session=?", (call_id, self.session)).fetchone()
        if not job:
            raise Fault("not_found", "Use the job ID returned by Bash or work_submit in this session.", field="call_id")
        log = self.store.private / (call_id + ".log")
        output = []
        if log.is_file():
            with log.open(encoding="utf-8", errors="replace") as stream:
                for number, text in enumerate(stream, 1):
                    if number >= line and keyword.casefold() in text.casefold():
                        output.append({"line": number, "text": text.rstrip("\\r\\n")[:1200]})
                        if len(output) == limit: break
        return {"call_id": call_id, "lines": output, "next_line": output[-1]["line"] + 1 if len(output) == limit else None}

    def edit_verified(self, run_id, path, old_string, new_string, expected_revision, replace_all=False):
        if len(expected_revision) != 64 or any(c not in "0123456789abcdef" for c in expected_revision.lower()):
            raise Fault("invalid_argument", "Expected the SHA-256 revision returned by Read", field="expected_revision")
        args = dict(path=path, old_string=old_string, new_string=new_string,
                    expected_revision=expected_revision.lower(), replace_all=replace_all)
        try:
            batch = self.call("code_mode", {"run_id": run_id, "input": args, "code": "return await tools.Edit(input);"})
        except Fault as exc:
            state = self.edit_status(run_id)
            cause = (exc.result.get("cause") or {}).get("code") or exc.result["code"]
            raise Fault(cause, str(exc), run_id=run_id, state=state["state"],
                        recovery="Query work_edit_status with run_id. Read again with work_read_batch on revision conflicts.") from exc
        changed = batch["value"]
        proof = self.call("verify_artifacts", {"files": [
            {"path": path, "sha256": changed["revision"], "min_bytes": 0}]})
        if not proof["passed"]:
            raise Fault("verification_failed", "Current file differs from the recorded edit",
                        run_id=run_id, expected_revision=changed["revision"])
        return {"run_id": run_id, **changed, "replayed": batch["steps"][0]["replayed"], "readback": proof}


class Discovery:
    browser = None

    def call(self, name, arguments):
        raise Fault("workspace_required", "Run this tool from a DimensionAgent Work task.")


def main():
    workspace = os.environ.get("DIMENSION_WORKSPACE")
    if workspace is None:
        # The plugin manager lists tools once before a task workspace exists.
        install_chains()
        # Provide public examples at discovery time so errors need never echo runtime input.
        registry.TOOLS["tool_call"]["_meta"] = {"dimensionagent/argumentExamples": {
            name: registry.call_example(name) for name in sorted(registry.TOOLS) if name != "tool_call"}}
        loop(Discovery(), protocol=True, full=False)
        return
    root = Path(workspace)
    if not root.is_absolute() or not root.is_dir():
        raise ValueError("DimensionAgent must supply an existing absolute Work workspace")
    runtime = WorkRuntime(root)
    try:
        loop(runtime, protocol=True, full=False)
    finally:
        runtime.close()


if __name__ == "__main__":
    main()
