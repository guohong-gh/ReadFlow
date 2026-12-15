import json,re,pathlib
p=r"C:\Users\34355\AppData\Local\Doubao\User Data\Default\.doubao\agent_mode\workspace\.sessions\38460295222312706\agents\m_0cwrIpch5xt\system\trajectory.jsonl"
ids={'2b85954b-1fea-44c3-9f31-db4a54a6f8bb':'head','dcd01053-499d-4009-b8f3-6bf541391531':'tail1','7fbfca63-3a89-422b-aecf-697764d74dea':'tail2'}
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
head=parse(res['head']); t1=parse(res['tail1']); t2=parse(res['tail2'])
lines={}
for i in range(1,301): lines[i]=head[i]
for i in range(837,970): lines[i]=t1[i]
for i in range(970,1173): lines[i]=t2.get(i,'')
# placeholder 301..836
out=[]
for i in range(1,301): out.append(lines[i])
out.append('<<SCRIPT_FUNCTIONS>>')
for i in range(837,1173): out.append(lines.get(i,''))
pathlib.Path(r'F:\vibeCoding\ReadFlow\scripts\_rv_head_tail.txt').write_text('\n'.join(out),encoding='utf-8')
print('head',len(head),'t1',min(t1),max(t1),'t2',min(t2),max(t2),'written',len(out))
