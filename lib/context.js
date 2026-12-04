// Contexto de cada pedido (P-09): quién es el usuario, sin pasarlo por todas las funciones.
// lib/machines.js lo usa para decirle a la máquina administrada qué usuario actúa (x-hermes-user).
import { AsyncLocalStorage } from 'node:async_hooks';
export const als = new AsyncLocalStorage();
export const currentUser = () => als.getStore()?.user || null;
