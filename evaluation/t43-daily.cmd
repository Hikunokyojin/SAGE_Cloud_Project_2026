@echo off
rem T4.3: one day's chunk of the five repeated 160-case runs (see evaluation\src\repeat-160.ts).
rem Run by the Windows scheduled task "SAGE T4.3 repeat runs"; safe to run by hand too.
cd /d "%~dp0.."
echo ==== %date% %time% >> evaluation\results\t43-daily.log
call npx tsx evaluation\src\repeat-160.ts --max 80 >> evaluation\results\t43-daily.log 2>&1
rem Then the 160-case ablations (evaluation\src\ablation-160.ts); they wait until the repeat runs are complete.
call npx tsx evaluation\src\ablation-160.ts --max 120 >> evaluation\results\t43-daily.log 2>&1
