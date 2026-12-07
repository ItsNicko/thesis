import json
with open(r'C:\\Users\\nicko\\thesis\\questions\\Acalympics.json', 'r', encoding='utf-8') as f:
    original = json.load(f)
total = 0
for topic in original['topics']:
    count = len(topic['questions'])
    print(topic['topic'] + ': ' + str(count))
    total += count
print('Total: ' + str(total))
