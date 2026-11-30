import QRCode from 'qrcode';

window.QRC = text => {
  const m = QRCode.create(text, { errorCorrectionLevel: 'H' }).modules;
  return { size: m.size, get: (r, c) => !!m.get(r, c) };
};
