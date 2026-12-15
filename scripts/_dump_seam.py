import json,re
p=r"C:\Users\34355\AppData\Local\Doubao\User Data\Default\.doubao\agent_mode\workspace\.sessions\38460295222312706\agents\m_0cwrIpch5xt\system\trajectory.jsonl"
ids={'2b85954b-1fea-44c3-9f31-db4a54a6f8bb':'cur','67e8fac7-18af-46d2-8df1-444ffd12b155':'old'}
res={}
for line in open(p,encoding='utf-8'):
 try:o=json.loads(line)
 except:continue
 if o.get('role')=='tool' and o.get('tool_call_id') in ids:res[ids[o['tool_call_id']]]=o.get('content','')
for name,a,b in [('cur',195,305),('old',150,280)]:
 print('====',name)
 for raw in res[name].splitlines():
  m=re.match(r'^(\d+)\t(.*)$',raw)
  if m and a<=int(m.group(1))<=b: print(m.group(1),m.group(2))
