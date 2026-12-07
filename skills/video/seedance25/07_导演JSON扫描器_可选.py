#!/usr/bin/env python3
"""Static preflight checks for Seedance 2.5 text and director JSON prompts."""

from __future__ import annotations

import argparse
import json
import math
import re
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Any


DIRECTOR_KEYS = {
    "shot_type",
    "camera_phase_schedule",
    "style_lock",
    "keyframe_first_frame",
    "reference_images",
    "audio",
    "performance_timeline",
    "negative_prompt",
}
STYLE_KEYS = {"medium", "aesthetic", "lighting"}
TIMELINE_KEYS = {"phase", "frame", "camera", "beat", "sfx", "dialogue"}

CJK_RE = re.compile(r"[\u3400-\u4dbf\u4e00-\u9fff]")
AT_BRACKET_RE = re.compile(r"@\[[^\]\r\n]+\]")
IMAGE_REF_RE = re.compile(r"@图片\d+")
PLACEHOLDER_RE = re.compile(
    r"\[[^\]\r\n]*(?:主体|场景|动作|目标|内容|状态|名称|数量|属性|时间段|秒数|占位符|N)[^\]\r\n]*\]"
)
NEGATIVE_FORBIDDEN = set("的了在从被还再又后向朝不无没非")

DISALLOWED_UNICODE = {
    "①": "带圈数字 1",
    "②": "带圈数字 2",
    "③": "带圈数字 3",
    "—": "em dash",
    "–": "en dash",
    "“": "弯双引号",
    "”": "弯双引号",
    "‘": "弯单引号",
    "’": "弯单引号",
    "→": "右箭头",
    "←": "左箭头",
    "★": "黑星",
}

PLATFORM_TERMS = (
    "喘息",
    "屁股",
    "露点",
    "私处",
    "赤裸",
    "光着",
    "肉体",
    "裸",
    "乳",
    "胸",
    "臀",
    "脱",
)
PLATFORM_ROOTS = tuple("阴性共党政府军警央")


@dataclass(frozen=True)
class Finding:
    level: str
    code: str
    message: str
    line: int | None = None

    def render(self) -> str:
        location = f" line {self.line}" if self.line is not None else ""
        return f"[{self.level}] {self.code}{location}: {self.message}"


def line_number(text: str, index: int) -> int:
    return text.count("\n", 0, index) + 1


def add(
    findings: list[Finding],
    level: str,
    code: str,
    message: str,
    text: str | None = None,
    index: int | None = None,
) -> None:
    line = line_number(text, index) if text is not None and index is not None else None
    findings.append(Finding(level, code, message, line))


def scan_common(text: str, findings: list[Finding], platform_scan: bool) -> None:
    for char, label in DISALLOWED_UNICODE.items():
        start = 0
        while True:
            index = text.find(char, start)
            if index < 0:
                break
            add(
                findings,
                "ERROR",
                "unicode",
                f"发现 {label} {char!r}；改用稳定的普通标点。",
                text,
                index,
            )
            start = index + 1

    for char in ("<", ">"):
        start = 0
        while True:
            index = text.find(char, start)
            if index < 0:
                break
            add(
                findings,
                "ERROR",
                "ascii-angle",
                f"发现 ASCII 尖括号 {char!r}；不要用尖括号标记音效或主体。",
                text,
                index,
            )
            start = index + 1

    for match in re.finditer(r"@\[[^\]\r\n]+\]\(", text):
        add(
            findings,
            "ERROR",
            "ref-link-swallow",
            "@引用后紧跟 ASCII 左括号，可能触发链接解析吞噬。",
            text,
            match.start(),
        )

    for match in re.finditer(r"@\[[^\]\r\n]*\s+[^\]\r\n]*\]", text):
        add(
            findings,
            "ERROR",
            "ref-space",
            f"引用内部包含空白：{match.group(0)!r}。",
            text,
            match.start(),
        )

    for match in re.finditer(r"\\(?:n|t|\\)", text):
        add(
            findings,
            "ERROR",
            "literal-escape",
            f"发现不允许的字面量转义 {match.group(0)!r}。",
            text,
            match.start(),
        )

    for marker in ("~~~",):
        index = text.find(marker)
        if index >= 0:
            add(
                findings,
                "ERROR",
                "markdown-fence",
                "最终 Prompt 文件中不应包含 Markdown 代码围栏。",
                text,
                index,
            )

    backtick_fence = chr(96) * 3
    index = text.find(backtick_fence)
    if index >= 0:
        add(
            findings,
            "ERROR",
            "markdown-fence",
            "最终 Prompt 文件中不应包含 Markdown 代码围栏。",
            text,
            index,
        )

    for match in PLACEHOLDER_RE.finditer(text):
        add(
            findings,
            "ERROR",
            "placeholder",
            f"发现未替换的模板占位符 {match.group(0)!r}。",
            text,
            match.start(),
        )

    for match in re.finditer(r"(?<![A-Za-z])'(?![A-Za-z])", text):
        add(
            findings,
            "WARNING",
            "apostrophe",
            "发现孤立 ASCII 撇号；确认不是复制链路中的不稳定标点。",
            text,
            match.start(),
        )

    if platform_scan:
        for term in PLATFORM_TERMS:
            start = 0
            while True:
                index = text.find(term, start)
                if index < 0:
                    break
                add(
                    findings,
                    "WARNING",
                    "platform-term",
                    f"历史平台扫描风险词命中 {term!r}；只在真实拒绝时改写。",
                    text,
                    index,
                )
                start = index + len(term)

        for root in PLATFORM_ROOTS:
            start = 0
            while True:
                index = text.find(root, start)
                if index < 0:
                    break
                add(
                    findings,
                    "WARNING",
                    "platform-root",
                    f"历史平台扫描风险字根命中 {root!r}；人工核对上下文。",
                    text,
                    index,
                )
                start = index + 1


def walk_keys(value: Any, path: str = "$") -> list[tuple[str, str]]:
    keys: list[tuple[str, str]] = []
    if isinstance(value, dict):
        for key, child in value.items():
            child_path = f"{path}.{key}"
            keys.append((key, child_path))
            keys.extend(walk_keys(child, child_path))
    elif isinstance(value, list):
        for index, child in enumerate(value):
            keys.extend(walk_keys(child, f"{path}[{index}]"))
    return keys


def require_string(
    container: dict[str, Any],
    key: str,
    findings: list[Finding],
    path: str = "$",
) -> str:
    value = container.get(key)
    if not isinstance(value, str):
        add(findings, "ERROR", "type", f"{path}.{key} 必须是字符串。")
        return ""
    return value


def scan_director_json(
    obj: Any,
    raw_text: str,
    findings: list[Finding],
    duration: float | None,
) -> None:
    if not isinstance(obj, dict):
        add(findings, "ERROR", "json-root", "导演 JSON 顶层必须是对象。")
        return

    actual_keys = set(obj)
    for key in sorted(DIRECTOR_KEYS - actual_keys):
        add(findings, "ERROR", "missing-key", f"缺少顶层字段 {key!r}。")
    for key in sorted(actual_keys - DIRECTOR_KEYS):
        add(findings, "ERROR", "extra-key", f"禁止自定义顶层字段 {key!r}。")

    for key, path in walk_keys(obj):
        if key.endswith("_lock") and key != "style_lock":
            add(findings, "ERROR", "custom-lock", f"禁止自定义锁字段 {path}。")

    require_string(obj, "shot_type", findings)
    require_string(obj, "camera_phase_schedule", findings)
    require_string(obj, "keyframe_first_frame", findings)
    require_string(obj, "audio", findings)

    style = obj.get("style_lock")
    if not isinstance(style, dict):
        add(findings, "ERROR", "style-lock", "$.style_lock 必须是对象。")
    else:
        style_keys = set(style)
        for key in sorted(STYLE_KEYS - style_keys):
            add(findings, "ERROR", "style-key", f"$.style_lock 缺少 {key!r}。")
        for key in sorted(style_keys - STYLE_KEYS):
            add(findings, "ERROR", "style-key", f"$.style_lock 禁止字段 {key!r}。")
        for key in STYLE_KEYS & style_keys:
            if not isinstance(style[key], str):
                add(findings, "ERROR", "style-type", f"$.style_lock.{key} 必须是字符串。")

    refs = obj.get("reference_images")
    ref_keys: set[str] = set()
    if not isinstance(refs, dict):
        add(findings, "ERROR", "references", "$.reference_images 必须是对象。")
    else:
        for key, value in refs.items():
            if not isinstance(key, str) or not isinstance(value, str):
                add(findings, "ERROR", "references", "reference_images 的 key 和 value 必须是字符串。")
                continue
            if key != key.strip():
                add(findings, "ERROR", "ref-key-space", f"素材 key 含首尾空格：{key!r}。")
            ref_keys.add(key)

    timeline = obj.get("performance_timeline")
    if not isinstance(timeline, list) or not timeline:
        add(findings, "ERROR", "timeline", "$.performance_timeline 必须是非空数组。")
    else:
        for index, beat in enumerate(timeline):
            path = f"$.performance_timeline[{index}]"
            if not isinstance(beat, dict):
                add(findings, "ERROR", "timeline-beat", f"{path} 必须是对象。")
                continue
            beat_keys = set(beat)
            for key in sorted(TIMELINE_KEYS - beat_keys):
                add(findings, "ERROR", "timeline-key", f"{path} 缺少 {key!r}。")
            for key in sorted(beat_keys - TIMELINE_KEYS):
                add(findings, "ERROR", "timeline-key", f"{path} 禁止字段 {key!r}。")
            for key in TIMELINE_KEYS & beat_keys:
                if not isinstance(beat[key], str):
                    add(findings, "ERROR", "timeline-type", f"{path}.{key} 必须是字符串。")

            camera = beat.get("camera", "")
            if isinstance(camera, str) and CJK_RE.search(camera):
                add(findings, "ERROR", "camera-language", f"{path}.camera 只能写英文相机动作。")

            sfx = beat.get("sfx", "")
            if isinstance(sfx, str) and sfx:
                if not (sfx.startswith("【") and sfx.endswith("】")):
                    add(findings, "ERROR", "sfx-brackets", f"{path}.sfx 必须用全角方括号包裹。")
                inside = sfx[1:-1] if len(sfx) >= 2 else sfx
                if CJK_RE.search(inside):
                    add(findings, "ERROR", "sfx-language", f"{path}.sfx 方括号内应使用纯英文声音描述。")

            dialogue = beat.get("dialogue", "")
            if isinstance(dialogue, str) and dialogue:
                if dialogue.count("{") != dialogue.count("}"):
                    add(findings, "ERROR", "dialogue-braces", f"{path}.dialogue 花括号不配对。")
                elif "{" not in dialogue:
                    add(
                        findings,
                        "WARNING",
                        "dialogue-braces",
                        f"{path}.dialogue 有内容但未见花括号台词；确认它只是发声说明。",
                    )

    negative = obj.get("negative_prompt")
    if not isinstance(negative, list):
        add(findings, "ERROR", "negative-type", "$.negative_prompt 必须是短词组数组。")
    else:
        for index, item in enumerate(negative):
            path = f"$.negative_prompt[{index}]"
            if not isinstance(item, str):
                add(findings, "ERROR", "negative-type", f"{path} 必须是字符串。")
                continue
            phrase = item.strip()
            if not phrase:
                add(findings, "ERROR", "negative-empty", f"{path} 不能为空。")
                continue
            if phrase != item:
                add(findings, "ERROR", "negative-space", f"{path} 含首尾空格。")
            if CJK_RE.search(phrase) and len(phrase) > 5:
                add(findings, "ERROR", "negative-length", f"{path} 中文词组超过 5 字：{phrase!r}。")
            forbidden = sorted(set(phrase) & NEGATIVE_FORBIDDEN)
            if forbidden:
                add(
                    findings,
                    "ERROR",
                    "negative-grammar",
                    f"{path} 含虚词或否定字 {''.join(forbidden)!r}；改成单概念短词组。",
                )

    nonempty_lines = [line for line in raw_text.splitlines() if line.strip()]
    if len(nonempty_lines) != 1:
        add(findings, "ERROR", "json-lines", "导演 JSON 交付文件必须压缩成单行。")

    if duration is not None:
        budget = math.floor(duration * 333)
        if len(raw_text) > budget:
            add(
                findings,
                "ERROR",
                "char-budget",
                f"字符数 {len(raw_text)} 超过经验预算 {budget}（{duration:g}s × 333）。",
            )

    if ref_keys:
        body = {key: value for key, value in obj.items() if key != "reference_images"}
        serialized_body = json.dumps(body, ensure_ascii=False)
        for image_ref in sorted(set(IMAGE_REF_RE.findall(serialized_body))):
            if image_ref not in ref_keys:
                add(
                    findings,
                    "ERROR",
                    "undefined-image-ref",
                    f"正文使用 {image_ref!r}，但 reference_images 未定义该 key。",
                )
        for bracket_ref in sorted(set(AT_BRACKET_RE.findall(serialized_body))):
            if bracket_ref not in ref_keys:
                add(
                    findings,
                    "WARNING",
                    "undefined-bracket-ref",
                    f"正文使用 {bracket_ref!r}，reference_images 未定义；若它是音频引用可忽略。",
                )


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Lint a Seedance 2.5 submission prompt or director JSON file."
    )
    parser.add_argument("path", type=Path, help="UTF-8 prompt file")
    parser.add_argument(
        "--mode",
        choices=("auto", "json", "text"),
        default="auto",
        help="input mode; auto treats a leading JSON object as director JSON",
    )
    parser.add_argument(
        "--duration",
        type=float,
        help="clip duration in seconds for the director JSON heuristic budget",
    )
    parser.add_argument(
        "--platform-scan",
        action="store_true",
        help="warn on historical platform-sensitive terms and roots",
    )
    parser.add_argument(
        "--strict-warnings",
        action="store_true",
        help="return non-zero when warnings are present",
    )
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    if args.duration is not None and args.duration <= 0:
        print("[ERROR] argument: --duration 必须大于 0。")
        return 2
    if not args.path.is_file():
        print(f"[ERROR] file: 找不到文件 {args.path}。")
        return 2

    try:
        text = args.path.read_text(encoding="utf-8-sig")
    except UnicodeDecodeError as exc:
        print(f"[ERROR] encoding: 文件不是有效 UTF-8：{exc}")
        return 2

    findings: list[Finding] = []
    scan_common(text, findings, args.platform_scan)

    stripped = text.lstrip()
    json_mode = args.mode == "json" or (args.mode == "auto" and stripped.startswith("{"))
    resolved_mode = "json" if json_mode else "text"

    if json_mode:
        try:
            obj = json.loads(text)
        except json.JSONDecodeError as exc:
            add(
                findings,
                "ERROR",
                "json-syntax",
                f"JSON 解析失败：{exc.msg}（line {exc.lineno}, column {exc.colno}）。",
            )
        else:
            scan_director_json(obj, text, findings, args.duration)
    elif args.duration is not None:
        add(
            findings,
            "WARNING",
            "duration-unused",
            "--duration 字符预算只对导演 JSON 生效；文本模式未应用。",
        )

    errors = [finding for finding in findings if finding.level == "ERROR"]
    warnings = [finding for finding in findings if finding.level == "WARNING"]

    print(f"Mode: {resolved_mode}")
    print(f"Characters: {len(text)}")
    print(f"Errors: {len(errors)}")
    for finding in errors:
        print(finding.render())
    print(f"Warnings: {len(warnings)}")
    for finding in warnings:
        print(finding.render())

    if errors:
        print("FAIL")
        return 1
    if warnings and args.strict_warnings:
        print("FAIL (strict warnings)")
        return 1
    print("PASS")
    return 0


if __name__ == "__main__":
    sys.exit(main())
