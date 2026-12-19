"""Offline integration check using the sibling ffmpeg-skill checkout and Cutflow binaries."""
import collections
import concurrent.futures
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

root = Path(__file__).resolve().parents[1]
skill = root.parent / 'ffmpeg-skill'
audit = json.loads((root / 'docs/ffmpeg-audit.json').read_text(encoding='utf-8'))
target = 'win32-x64' if sys.platform == 'win32' else 'darwin-arm64'
runtime = root / 'bin' / target
env = dict(os.environ, PATH=str(runtime) + os.pathsep + os.environ['PATH'],
           FFMPEG_SKILL_ASR_MODEL=str(root / 'bin/models/ggml-base.bin'), PYTHONDONTWRITEBYTECODE='1')
env.pop('FFMPEG_SKILL_USAGE_LOG', None)
ffmpeg = runtime / ('ffmpeg.exe' if sys.platform == 'win32' else 'ffmpeg')
demo = skill / 'demos/footage'
fixtures = audit['fixtures']


def path(s):
    if s.startswith(('assets/', 'demos/', 'scripts/')):
        return str(skill / s)
    if s.startswith('cutflow/bin/'):
        return str(root.parent / s)
    return s


def run(argv):
    proc = subprocess.run([sys.executable, '-B', *map(path, argv)], cwd=work, env=env,
                          capture_output=True, encoding='utf-8', timeout=180)
    try:
        data = json.loads(proc.stdout)
    except ValueError:
        data = {'error': {'message': proc.stderr[-240:]}}
    return proc.returncode, data


def check(case):
    name, argv = case['case'], case['argv']
    assert argv[0] == 'scripts/' + case['tool'] + '.py'
    code, result = run(argv)
    ok = code == 0 and result and not result.get('error') and result.get('status') != 'failed'
    if '-o' in argv:
        file = work / argv[argv.index('-o')+1]
        ok = ok and file.is_file() and file.stat().st_size > 0
    fallbacks = [f['code'] for f in result.get('diagnostics', {}).get('fallbacks', [])]
    item = dict(case=name, exit=code, verified=result.get('verified'),
                result='失败' if not ok else '降级' if fallbacks else '完成')
    if not ok or fallbacks:
        error = (result.get('error') or {}).get('message') or str(fallbacks)
        item['note'] = error.replace(str(work), '.').replace(str(root.parent), 'workspace')[:300]
        print(name, item['note'], flush=True)
    return item


with tempfile.TemporaryDirectory(prefix='cutflow-check-') as tmp:
    work = Path(tmp)
    for folder in ('outputs', 'frames', 'folder'):
        (work / folder).mkdir()
    if sys.platform == 'darwin':
        # Use a single known face and a writable temporary cache for the Latin fixtures.
        (work/'fonts').mkdir()
        (work/'fonts/Arial.ttf').symlink_to('/System/Library/Fonts/Supplemental/Arial.ttf')
        config = work/'fonts.conf'
        config.write_text(f'<fontconfig><dir>{work}/fonts</dir><cachedir>{work}/font-cache</cachedir></fontconfig>',encoding='utf-8')
        env['FONTCONFIG_FILE'] = str(config)
    for source, dest in [('ai_talk_en', 'small'), ('veo_sea', 'sea')]:
        subprocess.run([ffmpeg, '-v', 'error', '-i', demo / (source+'.mp4'), '-t', '4',
                        '-vf', 'scale=320:180', '-c:v', 'libx264', '-c:a', 'aac', work/(dest+'.mp4')], check=True)
    # An opaque MP4 is deliberately rejected by export.py --preset hap-alpha.
    subprocess.run([ffmpeg,'-v','error','-f','lavfi','-i','color=blue@0.5:s=320x180:r=24:d=2,format=argb',
                    '-c:v','qtrle',work/'alpha.mov'],check=True)
    for dest in ('backup.mp4','folder/main.mp4'):
        shutil.copyfile(work/'small.mp4', work/dest)
    for i in (1,2):
        shutil.copyfile(demo/f'slide_en_{i}.png', work/f'frames/frame_{i:04}.png')
    for name in ('lines.srt', 'grade.cube', 'recipe.json', 'project.json'):
        value = fixtures[name]
        (work/name).write_text(value if isinstance(value,str) else json.dumps(value),encoding='utf-8')
    for tag in ('dry','stop','from','preview'):
        project = dict(fixtures['project.json'],output=f'outputs/render-{tag}.mp4')
        (work/f'render-{tag}.json').write_text(json.dumps(project),encoding='utf-8')
    _, doctor = run(['scripts/_contract.py','doctor','--json'])
    print('Missing',doctor['missing'],doctor['missing_optional'],flush=True)
    cases = {entry['case']:entry for entry in audit['cases']}
    cases['export-hap']['argv'][1]='alpha.mov'
    ordered = ['render','render-stop','render-from','audio-extract','overlay','graphics-progress','join-wipeleft']
    tested = [check(cases.pop(k)) for k in ordered]
    with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
        tested.extend(pool.map(check,cases.values()))
    code, suite = run(['scripts/verify.py','demos/footage/veo_talk_en.mp4','--json'])
    stats = collections.Counter(item['result'] for item in tested)
    result = dict(fixtureNote='HAP Alpha 使用带半透明通道的 alpha.mov。ASR 指向内置 Base 模型。macOS 英文绘字在临时目录指定 Arial 字体。',platform=target, ffmpeg=doctor['ffmpeg'], missing=doctor['missing'],
                  optionalMissing=doctor['missing_optional'], totals=stats, cases=tested,
                  verify=dict(exit=code, total=suite.get('total'),failed=suite.get('failed')))
    print(stats, result['verify'])
    (root / 'docs' / f'ffmpeg-0.3-runtime-{target}.json').write_text(json.dumps(result,ensure_ascii=False,indent=2)+'\n',encoding='utf-8')
    sys.exit(int(bool(code or stats['失败'] or stats['降级'] or doctor['missing'])))
