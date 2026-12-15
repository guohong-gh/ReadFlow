import json, re, pathlib

p = r"C:\Users\34355\AppData\Local\Doubao\User Data\Default\.doubao\agent_mode\workspace\.sessions\38460295222312706\agents\m_0cwrIpch5xt\system\trajectory.jsonl"
ids = {
 '2b85954b-1fea-44c3-9f31-db4a54a6f8bb',
 '67e8fac7-18af-46d2-8df1-444ffd12b155',
 '397dadeb-085f-4968-bcaf-10d6e5c7bad3',
 '80b5da0f-e203-4ed5-a59b-7d48435d19d4',
 'dc4bd409-6cf2-49da-a326-1957e0e82951',
 'dcd01053-499d-4009-b8f3-6bf541391531',
 '7fbfca63-3a89-422b-aecf-697764d74dea',
}
res = {}
with open(p, encoding='utf-8') as f:
    for line in f:
        try: obj=json.loads(line)
        except: continue
        if obj.get('role')=='tool' and obj.get('tool_call_id') in ids:
            res[obj['tool_call_id']] = obj.get('content','')

chunks = {
 (1,300): '2b85954b-1fea-44c3-9f31-db4a54a6f8bb',
 (301,559): '67e8fac7-18af-46d2-8df1-444ffd12b155',
 (560,799): '397dadeb-085f-4968-bcaf-10d6e5c7bad3',
 (800,819): '80b5da0f-e203-4ed5-a59b-7d48435d19d4',
 (820,969): 'dcd01053-499d-4009-b8f3-6bf541391531',
 (970,1200): '7fbfca63-3a89-422b-aecf-697764d74dea',
}
lines = {}
for (a,b), cid in chunks.items():
    content = res.get(cid,'')
    for raw in content.splitlines():
        m = re.match(r'^(\d+)\t(.*)$', raw)
        if not m: continue
        n = int(m.group(1))
        if a <= n <= b:
            lines[n] = m.group(2)
print('coverage', len(lines), 'max', max(lines))
missing = [i for i in range(1,max(lines)+1) if i not in lines]
print('missing count', len(missing), missing[:20], missing[-20:])
out = '\n'.join(lines.get(i,'') for i in range(1,max(lines)+1)) + '\n'
pathlib.Path(r'F:\vibeCoding\ReadFlow\scripts\_ReaderView_composite.txt').write_text(out, encoding='utf-8')
for i in [298,299,300,301,302,558,559,560,561,798,799,800,801,818,819,820,821,968,969,970,971]:
    print(i, repr(lines.get(i,'MISSING'))[:120])
