// Missing intermediate certificates for a few Indian portals — certificate checks stay ON.
// Some sites send their certificate without the intermediate that links it to a trusted root
// ("unable to verify the first certificate"). For those hosts only, the relay trusts Node's normal
// root list plus that one intermediate (from the CA's official URL, matching the site's verified
// chain). Same list in backend-js/src/scrapers/extraCa.js. Files starting with "_" are not routes.
import tls from 'tls';
import https from 'https';

// newmangaloreport.gov.in — RapidSSL G5 TLS RSA4096 SHA384 2022 CA1 (DigiCert), valid to Jun 2032,
// sha256 bb320985266f61c5d182724f15cec428a698ed71262b4e097cb11aed8a41aae6
const RAPIDSSL_G5_2022 = `-----BEGIN CERTIFICATE-----
MIIGuzCCBKOgAwIBAgIQB08tjEN2qaC73bkZjsuy9TANBgkqhkiG9w0BAQwFADBN
MQswCQYDVQQGEwJVUzEXMBUGA1UEChMORGlnaUNlcnQsIEluYy4xJTAjBgNVBAMT
HERpZ2lDZXJ0IFRMUyBSU0E0MDk2IFJvb3QgRzUwHhcNMjIwNjAyMDAwMDAwWhcN
MzIwNjAxMjM1OTU5WjBYMQswCQYDVQQGEwJVUzEXMBUGA1UEChMORGlnaUNlcnQs
IEluYy4xMDAuBgNVBAMTJ1JhcGlkU1NMIEc1IFRMUyBSU0E0MDk2IFNIQTM4NCAy
MDIyIENBMTCCAiIwDQYJKoZIhvcNAQEBBQADggIPADCCAgoCggIBANBOM8wU0kOI
hwDLu+3xOEIzEU1Rf1S3B7HJARXIHpGCf5w27ue4OyiDYvaPDXgtHFimAph2gX0F
Ylwnd4jBU1GC3KtnE+5jeQdjiFRmxNxScoWxCvTmSjK+UtlVZKTmDA/xYKCzD/sO
Nv4DUdCwyKqJ/VTFRIIV6PpwbOT8OGmxkxRlzHdKdiWS040q5+XPE0zNSRYMW2PD
Lhfz3edwtjYP6b/3p3K2Q6s09exmTrFvgOqPrzsvvDQq1tTl70OIla7+CgmCyghp
WOkRcIK9t1tU9ySZNQSHuetgQ1sEG8oCThcXNlR+auhpSUhu7e0zuWeCQ2oI2XZ+
mzBTUyEbgrA2yzWRjO1LWFsIrT8GPOEMQFNBxuAacxvYDBK2c2/uOfi/LaFeDG+X
jPXW1ZZUyUxRFzdYMR49gSKJ7ZzaqY/Toq8+laZuTWpmk0bFiYDNee7Tqf49DWqj
4tvOx1kgOAVe/v6reNtT41ALTb+jnGtPLbgBKv1Ln990IrRQBMbCD52uXfSrPz4K
d8DtN1Z1y/FoROpt65VofX/KoPtK5A4/eA31YMDcLVuODIrRWTLspmRWTW+gEepW
YoFw/B7KUJwSiMCxB+VhhoTTqA0IoP2Vwdh0EM7uE24ZGGlZPxt3G8l02RclRj0V
bgtv55SCwTztwBeJwsWZ3bYBnijMFgz/AgMBAAGjggGKMIIBhjASBgNVHRMBAf8E
CDAGAQH/AgEAMB0GA1UdDgQWBBRiqREhM6ZNMIGzDH6bmY4jHtdjRjAfBgNVHSME
GDAWgBRRMxztNkCvF9MlzWlo8q9OIz6zQTAOBgNVHQ8BAf8EBAMCAYYwHQYDVR0l
BBYwFAYIKwYBBQUHAwEGCCsGAQUFBwMCMHoGCCsGAQUFBwEBBG4wbDAkBggrBgEF
BQcwAYYYaHR0cDovL29jc3AuZGlnaWNlcnQuY29tMEQGCCsGAQUFBzAChjhodHRw
Oi8vY2FjZXJ0cy5kaWdpY2VydC5jb20vRGlnaUNlcnRUTFNSU0E0MDk2Um9vdEc1
LmNydDBGBgNVHR8EPzA9MDugOaA3hjVodHRwOi8vY3JsMy5kaWdpY2VydC5jb20v
RGlnaUNlcnRUTFNSU0E0MDk2Um9vdEc1LmNybDA9BgNVHSAENjA0MAsGCWCGSAGG
/WwCATAHBgVngQwBATAIBgZngQwBAgEwCAYGZ4EMAQICMAgGBmeBDAECAzANBgkq
hkiG9w0BAQwFAAOCAgEAWqK1Mnk6eZPjSlDqVFVOK1BzYp9OM4rpqs/2xqE26M7a
OHxjA2FyJDOzV5cWk3t+SZr1SRTnOKcTqUpstu2pW0oRBYxeuGYiKQeNUZXC7fKa
m/CbPRArQnouyaA9vb619ZWqfpYrE/y41c/DhCwITLpn88JUCPyRRFxX7uqY3dXu
Mpc4aReaJaJaOfU7hPbAtd0/a3UlnVOUxL7hBgOdbHVXAKWVhH5736qAddpQtPuF
k0pU6+FLqpJmV9RteC7au6T2AxG46ZVetVghdrDaEmsoq2H2ozw2PSOfvQVDd3VE
Pjp/Nst7DhBb4L3KtD+qdTeDN9+0IXbhYLodoeFUs2Xi2lEiFitYrwy62dffI8h+
DUZ+4+W4+VtAymt8P9OeAAABb4OfUpVEDH0n1rPg8n9srkpMj5oUwITrmD2tJuhh
WGiqtA3soB+60o6N/NzJYKx4qQ61GileglggYvc6z6usVVeOmGUoq+Bc/Gmf5ivW
wqzRfO364bNktOFcDQtJRlhHDZ8CBhxvE6hPGwm1C4TuZ03IHkWWjQNrFCBsXy6z
v2ai2dtEtGydZ/eIP8BKmZmmdiDz8RtAkc0L07GovMzlgN4AgC50/pUpudfyesNt
PUXu3w2RgeEQJ7y+vKhNx6Qg2/7KjGZUxY+Fjj4yDssjCR1WxxC07GrGJjvCHew=
-----END CERTIFICATE-----`;

const EXTRA = {
  'newmangaloreport.gov.in': [RAPIDSSL_G5_2022],
};

const agents = new Map();
export function agentFor(hostname) {
  const host = String(hostname || '').toLowerCase();
  if (!EXTRA[host]) return undefined;
  if (!agents.has(host)) agents.set(host, new https.Agent({ ca: [...tls.rootCertificates, ...EXTRA[host]] }));
  return agents.get(host);
}
