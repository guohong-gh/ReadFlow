import json

p = r"C:\Users\34355\AppData\Local\Doubao\User Data\Default\.doubao\agent_mode\workspace\.sessions\38460295222312706\agents\m_0cwrIpch5xt\system\trajectory.jsonl"
calls = {}
order = []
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
                    calls[call['id']] = (fn.get('name'), args)
                    order.append((i, call['id'], fn.get('name'), args))
        elif obj.get('role') == 'tool':
            cid = obj.get('tool_call_id')
            if cid in calls:
                content = obj.get('content', '')
                calls[cid] = (*calls[cid], content)

print('calls', len(order))
for i, cid, name, args in order:
    entry = calls[cid]
    content = entry[2] if len(entry) > 2 else ''
    print(i, cid, name, len(content), args.get('old_string','')[:50].replace('\n',' '))
