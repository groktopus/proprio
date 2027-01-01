"""Execute the checked-in notebook without installing a notebook server."""

import argparse
import json
from pathlib import Path
import sys

from analysis import HERE


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--fixture", type=Path, default=HERE / "fixture")
    parser.add_argument("--study-index", type=Path, default=HERE / "study.json")
    parser.add_argument("--output", required=True, type=Path)
    args = parser.parse_args()
    notebook = json.loads((HERE / "cohort.ipynb").read_text())
    namespace = dict(FIXTURE=args.fixture, STUDY_INDEX=args.study_index, OUTPUT=args.output)
    for cell in notebook["cells"]:
        if cell["cell_type"] == "code":
            exec(compile("".join(cell["source"]), str(HERE / "cohort.ipynb"), "exec"), namespace)


if __name__ == "__main__":
    try:
        main()
    except (ValueError, OSError) as error:
        sys.exit(str(error))
