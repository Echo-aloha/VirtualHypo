import {readFileSync} from 'node:fs';
console.log(readFileSync(process.argv[2]).reduce((sum, byte) => sum + byte, 0));
