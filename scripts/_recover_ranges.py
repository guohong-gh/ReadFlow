import json, re

p = r"C:\Users\34355\AppData\Local\Doubao\User Data\Default\.doubao\agent_mode\workspace\.sessions\38460295222312706\agents\m_0cwrIpch5xt\system\trajectory.jsonl"
items=[]
with open(p, encoding='utf-8') as f:
    for i,line in enumerate(f):
        try: obj=json.loads(line)
        except: continue
        if obj.get('role')=='assistant':
            for call in obj.get('tool_calls') or []:
                fn=call.get('function',{}); args=fn.get('arguments')
                if isinstance(args,str):
                    try: args=json.loads(args)
                    except: args={}
                if fn.get('name')=='Read' and 'ReaderView.vue' in (args or {}).get('file_path',''):
                    items.append((i,call['id'],args,None))
        elif obj.get('role')=='tool':
            cid=obj.get('tool_call_id')
            for idx,it in enumerate(items):
                if it[1]==cid: items[idx]=(it[0],it[1],it[2],obj.get('content',''))
for i,cid,args,res in items:
    if not res: continue
    lines=[re.sub(r'^\d+\t','',x,count=1) for x in res.splitlines() if re.match(r'^\d+\t',x)]
    first=re.match(r'^(\d+)\t',res.splitlines()[0]).group(1) if res.splitlines() and re.match(r'^\d+\t',res.splitlines()[0]) else '?'
    last=re.match(r'^(\d+)\t',res.splitlines()[-1]).group(1) if res.splitlines() and re.match(r'^\d+\t',res.splitlines()[-1]) else '?'
    print(i,cid,'first',first,'last',last,'nlines',len(lines),'offset',args.get('offset'),'limit',args.get('limit'),'len',len(res))
