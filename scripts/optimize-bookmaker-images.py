"""Convert approved PDF image candidates to compact WebP files for prepared ZIPs."""

import hashlib
import json
from pathlib import Path
import re
import sys

from PIL import Image


def main(review_path, request_path, output_path):
    review = Path(review_path).resolve()
    output = Path(output_path).resolve()
    output.mkdir(parents=True, exist_ok=True)
    requested = json.loads(Path(request_path).read_text(encoding="utf-8"))
    result = {}
    for relative in sorted(set(requested)):
        if not isinstance(relative, str) or not re.fullmatch(r"candidates/p\d+-\d+\.png", relative):
            raise ValueError("Invalid approved candidate path.")
        source = (review / relative).resolve()
        if not source.is_relative_to(review) or not source.is_file():
            raise ValueError("An approved candidate is missing or outside the review folder.")
        with Image.open(source) as image:
            image.load()
            profile = image.info.get("icc_profile")
            mode = "RGBA" if "A" in image.getbands() or "transparency" in image.info else "RGB"
            converted = image.convert(mode)
            temp = output / f"{source.stem}.webp"
            converted.save(temp, format="WEBP", quality=92, method=6, exact=True,
                           **({"icc_profile": profile} if profile else {}))
        payload_hash = hashlib.sha256(temp.read_bytes()).hexdigest()
        final_name = f"{payload_hash}.webp"
        final_path = output / final_name
        if final_path != temp:
            temp.replace(final_path)
        result[relative] = {"file": final_name, "sha256": payload_hash}
    print(json.dumps(result, separators=(",", ":")))


if __name__ == "__main__":
    try:
        main(*sys.argv[1:])
    except (OSError, TypeError, ValueError) as error:
        sys.exit(str(error))
