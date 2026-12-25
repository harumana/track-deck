#!/usr/bin/env python3
"""TRACK DECK 공유 드라이브(supportsAllDrives) 파라미터 검사.

구글 공유 드라이브 안의 항목은 모든 Drive API v3 요청에 supportsAllDrives=true 가 붙어야 하고,
목록(files.list)에는 includeItemsFromAllDrives=true 도 함께 있어야 한다.
빠지면 403 "The supportsAllDrives parameter was not set to true." 가 난다.

이 환경에는 node가 없어서, 드라이브 요청을 만드는 자리마다 값이 있는지 소스로 확인한다.

사용법:
    python3 tools/check_drive_params.py
"""
import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent

CHECKS = [
    # (설명, 파일, 정규식)
    ('api() — 지원 누락 시 supportsAllDrives 를 덧붙인다', 'js/drive.js',
     r"if \(!/\[\?&\]supportsAllDrives=/\.test\(target\)\) \{\s*target \+= .*supportsAllDrives=true"),
    ('listFolder — supportsAllDrives', 'js/drive.js',
     r"async listFolder[\s\S]{0,600}supportsAllDrives: 'true',[\s\S]{0,40}includeItemsFromAllDrives: 'true'"),
    ('getFolderName — supportsAllDrives', 'js/drive.js',
     r"async getFolderName[\s\S]{0,300}fields: 'id,name', supportsAllDrives: 'true'"),
    ('blob — alt=media + supportsAllDrives', 'js/drive.js',
     r"async blob[\s\S]{0,300}alt: 'media', supportsAllDrives: 'true'"),
    ('streamUrl(public) — alt=media + supportsAllDrives', 'js/drive.js',
     r"streamUrl\(source, fileId\)[\s\S]{0,300}alt: 'media', key: source\.apiKey, supportsAllDrives: 'true'"),
    ('sw.js 프록시 — alt=media + supportsAllDrives', 'sw.js',
     r"drive/v3/files/\$\{[^}]+\}\?alt=media&supportsAllDrives=true"),
]


def main() -> int:
    bad = 0
    for label, rel, pattern in CHECKS:
        src = (ROOT / rel).read_text(encoding='utf-8')
        if re.search(pattern, src):
            print(f'✓ {label} ({rel})')
        else:
            bad += 1
            print(f'✗ {label} ({rel}) — 패턴 없음: {pattern}')

    # Drive 요청을 만드는 곳은 js/·sw.js 뿐이어야 한다 (다른 파일에 생기면 여기서 잡는다)
    stray = []
    for path in sorted(ROOT.glob('**/*.js')):
        if '.git' in path.parts or path.name == 'sw.js' or path.parent.name == 'js':
            continue
        if 'googleapis.com/drive' in path.read_text(encoding='utf-8'):
            stray.append(str(path.relative_to(ROOT)))
    if stray:
        bad += 1
        print('✗ 예상 밖 파일에서 Drive API 호출: ' + ', '.join(stray))
    else:
        print('✓ Drive API 호출은 js/·sw.js 에만 있다')

    print(('\n문제 %d개' % bad) if bad else '\n모두 통과')
    return 1 if bad else 0


if __name__ == '__main__':
    sys.exit(main())
