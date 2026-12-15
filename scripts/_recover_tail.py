import json

p = r"C:\Users\34355\AppData\Local\Doubao\User Data\Default\.doubao\agent_mode\workspace\.sessions\38460295222312706\agents\m_0cwrIpch5xt\system\trajectory.jsonl"
items = []
with open(p, encoding='utf-8') as f:
    for i, line in enumerate(f):
        try:
            obj = json.loads(line)
        except Exception:
            continue
        if obj.get('role') == 'assistant':
            for call in obj.get('tool_calls') or []:
                fn = call.get('function', {})
                args = fn.get('arguments')
                if isinstance(args, str):
                    try:
                        args = json.loads(args)
                    except Exception:
                        args = {}
                path = (args or {}).get('file_path', '')
                if 'ReaderView.vue' in path:
                    items.append({'line': i, 'id': call['id'], 'name': fn.get('name'), 'args': args, 'result': None})
        elif obj.get('role') == 'tool':
            cid = obj.get('tool_call_id')
            for item in reversed(items):
                if item['id'] == cid:
                    item['result'] = obj.get('content', '')
                    break

for item in items:
    if item['line'] >= 3600:
        print('---', item['line'], item['name'], len(item['args'].get('content','')), len(item['args'].get('old_string','')), len(item['args'].get('new_string','')))
        if item['name'] == 'Write':
            print(item['args'].get('content','')[:500])
        print('result', (item['result'] or '')[:100])
