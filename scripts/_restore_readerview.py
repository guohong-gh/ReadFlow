import json, re, pathlib

p = r"C:\Users\34355\AppData\Local\Doubao\User Data\Default\.doubao\agent_mode\workspace\.sessions\38460295222312706\agents\m_0cwrIpch5xt\system\trajectory.jsonl"
target_id = '2b85954b-1fea-44c3-9f31-db4a54a6f8bb'
result = None
with open(p, encoding='utf-8') as f:
    for line in f:
        try:
            obj = json.loads(line)
        except Exception:
            continue
        if obj.get('role') == 'tool' and obj.get('tool_call_id') == target_id:
            result = obj.get('content', '')
            break
if result is None:
    raise SystemExit('not found')
lines = result.splitlines()
if not re.match(r'^\d+\t', lines[0]):
    raise SystemExit('not line numbered')
content = '\n'.join(re.sub(r'^\d+\t', '', line, count=1) for line in lines) + '\n'
pathlib.Path(r'F:\vibeCoding\ReadFlow\src\views\ReaderView.vue').write_text(content, encoding='utf-8')
print('restored', len(content), 'chars', len(lines), 'lines')
