/**
 * CLI: servidor de la API HTTP (backend del frontend/Twilio de la semana 1).
 *   npm run api -- --puerto 3000   (o API_PUERTO / API_CLAVE en .env)
 */
import { iniciarApiDeEntorno } from '../api/servidor';
import 'dotenv/config';

const { url } = await iniciarApiDeEntorno();
console.log(`🚪 API escuchando en ${url}`);
console.log('   /healthz público; el resto exige encabezado X-API-Key.');
console.log('   El worker de la cola corre aparte: npm run worker (o ?esperar=1 en /api/tickets).');
