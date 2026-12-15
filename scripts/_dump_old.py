import json, re, pathlib
p = r"C:\Users\34355\AppData\Local\Doubao\User Data\Default\.doubao\agent_mode\workspace\.sessions\38460295222312706\agents\m_0cwrIpch5xt\system\trajectory.jsonl"
ids={'67e8fac7-18af-46d2-8df1-444ffd12b155':'oldfull','397dadeb-085f-4968-bcaf-10d6e5c7bad3':'mid','2b85954b-1fea-44c3-9f31-db4a54a6f8bb':'cur1'}
res={}
with open(p,encoding='utf-8') as f:
    for line in f:
        try:o=json.loads(line)
        except:continue
        if o.get('role')=='tool' and o.get('tool_call_id') in ids:res[ids[o['tool_call_id']]]=o.get('content','')
def parse(s):
    d={}
    for raw in s.splitlines():
        m=re.match(r'^(\d+)\t(.*)$',raw)
        if m:d[int(m.group(1))]=m.group(2)
    return d
old=parse(res['oldfull']); mid=parse(res['mid']); cur=parse(res['cur1'])
print('OLD 280-360')
for i in range(280,361): print(f'{i}: {old.get(i,"")}')
print('OLD 361-560')
for i in range(361,561): print(f'{i}: {old.get(i,"")}')
