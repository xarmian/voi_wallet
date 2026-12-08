import { readFileSync } from 'fs';
import path from 'path';
import algosdk from 'algosdk';

/** A captured node response, as the raw JSON text the node sent. */
export function fixtureText(name: string): string {
  return readFileSync(path.join(__dirname, 'fixtures', name), 'utf8');
}

/** A captured response decoded into the model the algosdk client returns. */
export function fixtureModel<T extends algosdk.Encodable>(
  name: string,
  model: algosdk.EncodableClass<T>
): T {
  return algosdk.decodeJSON(fixtureText(name), model);
}
