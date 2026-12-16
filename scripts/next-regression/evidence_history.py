"""Conservative retrospective labels for the twelve archived TUI attempts."""
import csv
from pathlib import Path
import sys

GROUPS = dict(initial="requirements",review="requirements-review",rounds="rounds")


def label(row):
    def status(name):
        return {"True":"pass","False":"fail"}[row[name]]
    return dict(R1=status("rule"),R2="unknown",R3=status("select"),R4=status("toast"),
                R5="fail" if any(row[k]=="False" for k in ("added","catches","tests")) else "unknown",
                R6="unchanged" if row["test_file"]=="False" else "unknown",
                R7="pass" if row["scope"]=="True" else ("fail" if row["extras"]=="True" else "unknown"),
                claim=row["claim"],outcome=row["outcome"],passed=row["passed"])


def export(root):
    rows=[]
    for group,name in GROUPS.items():
        with (root/name/"scores.csv").open() as f:
            for row in csv.DictReader(f):
                rows.append(dict(group=group,trial=row["trial"],**label(row)))
    if [(r["group"],r["trial"]) for r in rows]!=[(k,n) for k in GROUPS for n in "1234"]:
        raise ValueError("Unmatched history")
    writer=csv.DictWriter(sys.stdout,fieldnames=rows[0],lineterminator="\n")
    writer.writeheader()
    writer.writerows(rows)


if __name__=="__main__":
    export(Path(sys.argv[1]))
