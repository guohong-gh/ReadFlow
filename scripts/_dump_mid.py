import json, re
p=r"C:\Users\34355\AppData\Local\Doubao\User Data\Default\.doubao\agent_mode\workspace\.sessions\38460295222312706\agents\m_0cwrIpch5xt\system\trajectory.jsonl"
ids={'397dadeb-085f-4968-bcaf-10d6e5c7bad3':'mid','dcd01053-499d-4009-b8f3-6bf541391531':'late','80b5da0f-e203-4ed5-a59b-7d48435d19d4':'p800'}
res={}
for line in open(p,encoding='utf-8'):
    try:o=json.loads(line)
    except:continue
    if o.get('role')=='tool' and o.get('tool_call_id') in ids:res[ids[o['tool_call_id']]]=o.get('content','')
def parse(s):
    d={}
    for raw in s.splitlines():
        m=re.match(r'^(\d+)\t(.*)$',raw)
        if m:d[int(m.group(1))]=m.group(2)
    return d
for name in ['mid','late','p800']:
    print('====',name)
    d=parse(res[name]); keys=sorted(d)
    print('range',keys[0],keys[-1])
    for i in keys: print(f'{i}: {d[i]}')
