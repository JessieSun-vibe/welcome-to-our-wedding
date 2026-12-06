import fs from 'node:fs';
const types={'index.html':'text/html; charset=utf-8','rsvp.js':'application/javascript','illustration.svg':'image/svg+xml','cover.jpg':'image/jpeg','opening.mp4':'video/mp4'};
const entries=Object.entries(types).map(([name,type])=>['/'+name,[type,fs.readFileSync('assets/'+name).toString('base64')]]);
fs.appendFileSync('dist/server/index.js','\nconst assets = '+JSON.stringify(Object.fromEntries(entries))+';\n');
