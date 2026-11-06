#!/usr/bin/env python3
"""Convert ONE locally captured, personally reviewed notice. Never fetches URLs.

Requires: beautifulsoup4 markdownify. This is deliberately not a crawler.
Capture JSON from the currently open browser page only; inspect screenshots and
compare the entire text before running with --review-note. Review image text by
hand and supply --image-text when necessary. Attachments remain linked originals.
"""
import argparse
import json
import re
from pathlib import Path
from urllib.parse import urljoin
from bs4 import BeautifulSoup
from markdownify import markdownify

root = Path(__file__).resolve().parent.parent
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument('id', help='One article ID, never a list or URL')
parser.add_argument('--review-note', required=True)
parser.add_argument('--image-text', type=Path)
a = parser.parse_args()
if not re.fullmatch(r'\d+', a.id):
    parser.error('Expected one numeric article ID')
source = root / 'artifacts/review' / f'{a.id}.json'
record = json.loads(source.read_text())
url = f'https://cis.inha.ac.kr/bbs/sgcs/2315/{a.id}/artclView.do'
soup = BeautifulSoup(record['html'], 'html.parser')
attachments = BeautifulSoup(record.get('attachments') or '', 'html.parser')
for el in soup(['script', 'style']):
    el.decompose()
for el in soup.select('a[href]'):
    el['href'] = urljoin(url, el['href'])
for el in soup.select('img[src]'):
    el['src'] = urljoin(url, el['src'])

# Expand merged cells: every row retains its month/category and column meaning.
for table in list(soup.find_all('table'))[::-1]:
    grid = []
    pending = {}
    for tr in table.find_all('tr', recursive=True):
        if tr.find_parent('table') != table:
            continue
        cells = tr.find_all(['td', 'th'], recursive=False)
        if not cells:
            continue
        row, col = [], 0
        def carried():
            global col
            while col in pending:
                text, left = pending[col]
                row.append(text)
                if left == 1:
                    del pending[col]
                else:
                    pending[col] = (text, left-1)
                col += 1
        for cell in cells:
            carried()
            text = markdownify(cell.decode_contents(), heading_style='ATX').strip().replace('\n', '<br>').replace('|', '\\|')
            colspan, rowspan = int(cell.get('colspan', 1)), int(cell.get('rowspan', 1))
            for _ in range(colspan):
                row.append(text)
                if rowspan > 1:
                    pending[col] = (text, rowspan-1)
                col += 1
        carried()
        grid.append(row)
    if not grid:
        continue
    width = max(map(len, grid))
    lines = ['| ' + ' | '.join(row + ['']*(width-len(row))) + ' |' for row in grid]
    lines.insert(1, '| ' + ' | '.join(['---']*width) + ' |')
    token = f'HELL0INHATABLE{len(locals().get("table_map", {}))}END'
    if 'table_map' not in locals():
        table_map = {}
    table_map[token] = '\n\n' + '\n'.join(lines) + '\n\n'
    table.replace_with(token)
body = markdownify(str(soup), heading_style='ATX', bullets='-').strip()
for token, table in locals().get('table_map', {}).items():
    body = body.replace(token, table)
body = re.sub(r'\n{3,}', '\n\n', body)
images = soup.find_all('img')
if images and not a.image_text:
    parser.error('Body images require personally reviewed --image-text before verification')
if a.image_text:
    body += '\n\n## Text transcribed from notice images\n\n' + a.image_text.read_text().strip()
links = []
for link in attachments.select('a[href]'):
    target = link['href']
    if target.startswith('javascript:'):
        continue
    links.append(f'- [{link.get_text(" ", strip=True)}]({urljoin(url, target)})')
body += '\n\n## Attachments\n\n' + ('\n'.join(links) if links else 'No downloadable attachments listed on the notice.')
if links:
    body += '\n\nThe attachment links are preserved. The linked files are not transcribed in this notice; consult the originals for their contents.'
head = record.get('head', '')
dates = re.findall(r'\d{4}\.\d{2}\.\d{2}', head)
metadata = {
    'id': a.id, 'title': record['title'], 'url': url,
    'publishedAt': dates[0].replace('.', '-') if dates else '',
    'reviewedAt': '2026-11-06', 'reviewStatus': 'verified',
    'reviewNote': a.review_note,
}
front = '\n'.join(f'{k}: {json.dumps(v, ensure_ascii=False)}' for k,v in metadata.items())
output = root / 'content/notices' / f'{a.id}.md'
output.parent.mkdir(parents=True, exist_ok=True)
output.write_text(f'---\n{front}\n---\n\n# {record["title"]}\n\n{body}\n\n## Original notice\n\n[View this notice on the CIS website]({url})\n')
print(f'Saved {output.name}: {len(body)} characters; {len(locals().get("table_map", {}))} tables; {len(images)} images; {len(links)} attachment links.')
