"""Capture and render a new initial-wave dry run. No apply mode exists."""
import argparse
from pathlib import Path
import subprocess
import sys

if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__);parser.add_argument('--output',required=True)
    args=parser.parse_args();audit=Path(__file__).resolve().parent;root=audit.parent;output=Path(args.output).resolve()
    subprocess.run([sys.executable,str(audit/'collect_initial_wave.py'),'--output',str(output)],check=True)
    subprocess.run(['node','--import','tsx',str(audit/'analyze_initial_wave.ts'),str(output)],cwd=root,check=True)
    subprocess.run([sys.executable,str(audit/'verify_initial_wave.py'),str(output)],check=True)
