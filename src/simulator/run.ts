import { SmppSimulator } from './smpp-simulator.js';

const sim = new SmppSimulator({
  port: Number(process.env.SMPP_PORT ?? 2775),
  systemId: process.env.SMPP_SYSTEM_ID ?? 'simlat',
  password: process.env.SMPP_PASSWORD ?? 'simlat',
  log: (m) => console.log(`[simulador] ${m}`),
});
await sim.start();
console.log(`Simulador SMPP escuchando en el puerto ${sim.port}`);
