import os
import re
import shutil
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(os.path.dirname(HERE))
ROOT = os.path.join(REPO, "apps", "desktop")
OUT = os.path.join(HERE, "out")
SITE = os.path.join(OUT, "site")

subprocess.run([sys.executable, os.path.join(HERE, "prepare.py")], check=True)
subprocess.run(["npm", "run", "build"], cwd=ROOT, check=True)

if os.path.isdir(SITE):
    shutil.rmtree(SITE)
shutil.copytree(os.path.join(ROOT, "dist"), SITE)
shutil.copyfile(os.path.join(OUT, "fixtures.js"), os.path.join(SITE, "fixtures.js"))
shutil.copyfile(os.path.join(HERE, "mock.js"), os.path.join(SITE, "mock.js"))

index = os.path.join(SITE, "index.html")
html = open(index, encoding="utf-8").read()
inject = (
    '    <script src="./fixtures.js"></script>\n'
    '    <script src="./mock.js"></script>\n'
)
if "./mock.js" not in html:
    html = re.sub(r"(\s*)(<script type=\"module\")", "\n" + inject + r"\2", html, count=1)
open(index, "w", encoding="utf-8").write(html)

print("site ready", SITE)
print(html)
