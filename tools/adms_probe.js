const http = require('http');
const { URL } = require('url');

const PORT = Number(process.env.ADMS_PROBE_PORT || 8081);

function text(res, status, body) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'text/plain');
  res.end(body);
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://' + (req.headers.host || 'localhost'));
  const chunks = [];

  req.on('data', chunk => chunks.push(chunk));
  req.on('end', () => {
    const body = Buffer.concat(chunks).toString('utf8');
    console.log('\n--- ADMS REQUEST ---');
    console.log(new Date().toISOString(), req.method, url.pathname + url.search);
    console.log('SN =', url.searchParams.get('SN') || '(none)');
    console.log('table =', url.searchParams.get('table') || '(none)');
    console.log('headers =', JSON.stringify(req.headers, null, 2));
    if (body) console.log('body =\n' + body);

    if (url.pathname === '/iclock/cdata' && req.method === 'GET') {
      const serial = url.searchParams.get('SN') || 'UNKNOWN';
      const stamp = Math.floor(Date.now() / 1000);
      return text(res, 200,
        'GET OPTION FROM: ' + serial + '\n' +
        'STAMP=' + stamp + '\n' +
        'Realtime=1\n' +
        'TransInterval=1\n' +
        'Encrypt=None\n'
      );
    }

    if (url.pathname === '/iclock/cdata' && req.method === 'POST') {
      const count = body.split(/\r?\n/).filter(Boolean).length;
      return text(res, 200, 'OK: ' + count);
    }

    if (
      (url.pathname === '/iclock/getrequest' && req.method === 'GET') ||
      (url.pathname === '/iclock/devicecmd' && req.method === 'POST')
    ) {
      return text(res, 200, 'OK');
    }

    return text(res, 404, 'NOT FOUND');
  });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log('Staffivo eSSL ADMS probe listening on http://0.0.0.0:' + PORT);
  console.log('Point the K90 Pro ADMS Server Address to your laptop IP and Server Port to ' + PORT + '.');
  console.log('Press Ctrl+C to stop.');
});
