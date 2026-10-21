const assert = require('assert');
const fs = require('fs');
const path = require('path');

const source = fs.readFileSync(path.join(__dirname, '..', 'server', 'index.js'), 'utf8');
const redirect = "app.get('/', (req, res) => res.redirect(302, '/login.html'))";
const staticMiddleware = "app.use(express.static(path.join(__dirname, '..', 'public')));";

const redirectIndex = source.indexOf(redirect);
const staticIndex = source.indexOf(staticMiddleware);

assert(redirectIndex >= 0, 'The server must redirect the domain root to /login.html.');
assert(staticIndex >= 0, 'The public static middleware must remain configured.');
assert(redirectIndex < staticIndex, 'The root redirect must be registered before static middleware.');

console.log('Root URL login redirect regression passed.');
