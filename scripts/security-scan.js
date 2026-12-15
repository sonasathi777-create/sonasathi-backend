// Scan tracked source without printing suspected credentials. History rotation
// and provider revocation remain separate operational requirements.
import { execFileSync } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';
const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], { encoding: 'utf8' }).split('\0').filter(Boolean);
const findings = [];
for (const file of files) {
  if (!existsSync(file)) continue;
  if (/(^|\/)\.env(?:\.|$)/.test(file) && !file.endsWith('.env.example')) { findings.push({ file, rule: 'Private environment file is tracked' }); continue; }
  if (/package-lock\.json$|\.(png|jpe?g|webp|ico|woff2?|zip|exe)$/i.test(file)) continue;
  const text = readFileSync(file, 'utf8');
  const rules = [
    ['Private key material', /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/],
    ['Embedded database credentials', /mongodb(?:\+srv)?:\/\/[^\s/:<>]+:[^\s@<>]+@/],
    ['Provider secret token', /\b(?:sk_(?:test|live)_[A-Za-z0-9]{24,}|re_[A-Za-z0-9]{24,}|AKIA[0-9A-Z]{16})\b/],
  ];
  for (const [rule, pattern] of rules) if (pattern.test(text)) findings.push({ file, rule });
}
if (findings.length) { console.error(JSON.stringify({ status: 'failed', findings }, null, 2)); process.exitCode = 1; }
else console.log(`Credential scan passed for ${files.length} tracked and new source files. Provider rotation/history review is not covered by this scan.`);
