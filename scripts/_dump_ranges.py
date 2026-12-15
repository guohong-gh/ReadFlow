import json,re
p=r"C:\Users\34355\AppData\Local\Doubao\User Data\Default\.doubao\agent_mode\workspace\.sessions\38460295222312706\agents\m_0cwrIpch5xt\system\trajectory.jsonl"
ids={'fbf0a4d6-e350-44a8-b14f-a54830c87495':'r390','51ef679a-9144-4a57-97ae-6148862c46dc':'r165','2ea693d7-c7da-4b87-bfbc-4719198a81b2':'r1'}
res={}
for line in open(p,encoding='utf-8'):
    try:o=json.loads(line)
    except:continue
    if o.get('role')=='tool' and o.get('tool_call_id') in ids:res[ids[o['tool_call_id']]]=o.get('content','')
for name in ['r390','r165','r1']:
    print('====',name)
    for raw in res[name].splitlines():
        m=re.match(r'^(\d+)\t(.*)$',raw)
        if m: print(m.group(1),m.group(2))
