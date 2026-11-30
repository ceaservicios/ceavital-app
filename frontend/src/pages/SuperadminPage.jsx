import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { api, ApiError, setCsrfSuperadmin } from '../api/client.js';
import { formatearFecha, formatearFechaHora, formatearUsd } from '../utils/format.js';
import ConfigurarDosfa from '../components/ConfigurarDosfa.jsx';
import SuperadminAdmins from './SuperadminAdmins.jsx';
import {
  delCobro,
  LineaCotizacion,
  nombreDelCobro,
  SeccionAbono,
  SeccionImplementacion,
  SeccionModificaciones,
  TablaAviso,
  textoVencimientoMovido,
} from './SuperadminCobro.jsx';
import SuperadminCopias from './SuperadminCopias.jsx';
import SuperadminCorreo from './SuperadminCorreo.jsx';
import SuperadminPagos from './SuperadminPagos.jsx';
import SuperadminRegistro from './SuperadminRegistro.jsx';
import SuperadminSeguridad from './SuperadminSeguridad.jsx';
import './SuperadminPage.css';

// Panel de CEA sobre esta instalación (/sa): estado, plan y módulos, cuota y pagos (en dólares desde el
// 2026-10-21: aviso del mes, implementación, abono y modificaciones, ver SuperadminCobro.jsx), topes de
// usuarios y Administradores del negocio, los dos correos, copias de seguridad, seguridad, registro de acciones y la
// verificación en dos pasos propia. Arriba, una franja fija con las cifras clave (instalación, plan,
// vencimiento y aviso del mes) y abajo una pestaña por tema (rediseño 2026-10-29).
// Sesión propia (cookie sa_token + token CSRF en memoria), aparte del sistema del negocio. Sin la
// verificación en dos pasos configurada, lo único que se ve es la pantalla para activarla (EST-01 §4).

const PESTANAS = [
  { id: 'estado', nombre: 'Estado' },
  { id: 'plan', nombre: 'Plan' },
  { id: 'cuota', nombre: 'Cuota y pagos' },
  { id: 'usuarios', nombre: 'Usuarios' },
  { id: 'correo', nombre: 'Correo' },
  { id: 'copias', nombre: 'Copias de seguridad' },
  { id: 'seguridad', nombre: 'Seguridad' },
  { id: 'registro', nombre: 'Registro' },
  { id: 'verificacion', nombre: 'Mi verificación' },
];

const ETIQUETA_AVISO = {
  por_vencer: 'Por vencer',
  vence_hoy: 'Vence hoy',
  vencida: 'Vencida',
  suspension_proxima: 'Aviso de suspensión',
  suspendida: 'Suspendida',
};

const ETIQUETA_ROL = { admin: 'Administradores', encargado: 'Encargados', cajero: 'Cajeros' };

const ESTADO_CUOTA = {
  sin_definir: { texto: 'Sin cuota definida', corto: 'Sin definir', clase: 'sa-chip-neutro' },
  vigente: { texto: 'Cuota vigente', corto: 'Vigente', clase: 'sa-chip-ok' },
  por_vencer: { texto: 'Cuota por vencer', corto: 'Por vencer', clase: 'sa-chip-aviso' },
  vencida: { texto: 'Cuota vencida', corto: 'Vencida', clase: 'sa-chip-alerta' },
};

const ETIQUETA_COBRO = { implementacion: 'Implementación', abono: 'Abono' };

// La suspensión cuenta desde el vencimiento sin pagar más viejo, de la implementación o del abono
// (cuota.suspende_vence, 2026-11-09).
function textoSuspension(instancia) {
  const { cuota } = instancia;
  if (!cuota.suspender_dias) return 'Sin suspensión automática.';
  if (!cuota.suspende_el || instancia.estado === 'suspendida') return `Se suspende automáticamente a los ${cuota.suspender_dias} días del vencimiento.`;
  if (instancia.suspension_auto_vence === cuota.suspende_vence) return 'Reactivada manualmente sin el pago: no se vuelve a suspender por este vencimiento.';
  if (cuota.dias_para_suspender <= 0) return 'Se suspende automáticamente en la próxima revisión (dentro de una hora).';
  return `Se suspende automáticamente el ${formatearFecha(cuota.suspende_el)} si no se registra el pago del ${formatearFecha(cuota.suspende_vence)}.`;
}

function textoDias(cuota) {
  if (cuota.dias_restantes === null) return '';
  if (cuota.dias_restantes === 0) return 'vence hoy';
  if (cuota.dias_restantes > 0) return `faltan ${cuota.dias_restantes} día${cuota.dias_restantes === 1 ? '' : 's'}`;
  const atraso = -cuota.dias_restantes;
  return `venció hace ${atraso} día${atraso === 1 ? '' : 's'}`;
}

// Plan más chico cuyos módulos están todos incluidos en `plan`: se muestra como "Todo lo del Plan
// Comercio, más:" en vez de repetir su lista.
function planIncluido(plan, planes) {
  return planes
    .filter((p) => p.id !== plan.id && p.modulos.length < plan.modulos.length && p.modulos.every((m) => plan.modulos.includes(m)))
    .sort((a, b) => b.modulos.length - a.modulos.length)[0];
}

export default function SuperadminPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const [parametros, setParametros] = useSearchParams();
  const [panel, setPanel] = useState(null);
  const [usuario, setUsuario] = useState('');
  const [dosfa, setDosfa] = useState(null); // estado de su verificación en dos pasos
  const [pendienteDosfa, setPendienteDosfa] = useState(false);
  const [error, setError] = useState(null);
  // EST-01 §3: si el ingreso cerró una sesión abierta en otro dispositivo, se le avisa.
  const [aviso, setAviso] = useState(() =>
    location.state?.sesionAnteriorCerrada ? 'Se cerró la sesión que tenías abierta en otro dispositivo.' : null
  );
  const [ocupado, setOcupado] = useState(false);
  const guardia = useRef(false); // sincrónica: un doble click no manda dos veces

  const [confirmando, setConfirmando] = useState(null); // 'suspender' | 'reactivar' | 'plan:<id>'
  const [motivo, setMotivo] = useState('');
  const [vence, setVence] = useState('');
  const [avisoDias, setAvisoDias] = useState('15');
  const [suspenderDias, setSuspenderDias] = useState('');
  const [avisoSuspension, setAvisoSuspension] = useState('0');
  const [emailEmpresa, setEmailEmpresa] = useState('');
  const [topes, setTopes] = useState({ admin: '', encargado: '', cajero: '', portal: '' });

  // La pestaña va en la dirección (?pestana=plan): sobrevive a una recarga.
  const pestana = PESTANAS.some((p) => p.id === parametros.get('pestana')) ? parametros.get('pestana') : 'estado';

  const irAlLogin = useCallback(() => navigate('/login', { replace: true }), [navigate]);

  // El aviso de la sesión anterior ya se tomó: se saca del historial para que no vuelva al recargar.
  useEffect(() => {
    if (location.state?.sesionAnteriorCerrada) navigate(`${location.pathname}${location.search}`, { replace: true, state: null });
  }, [location, navigate]);

  const cargar = useCallback(async () => {
    const data = await api.get('/sa/panel');
    setPanel(data);
    setVence(data.instancia.cuota.vence ?? '');
    setAvisoDias(String(data.instancia.cuota.aviso_dias));
    setSuspenderDias(data.instancia.cuota.suspender_dias ? String(data.instancia.cuota.suspender_dias) : '');
    setAvisoSuspension(String(data.instancia.cuota.aviso_suspension_dias));
    setEmailEmpresa(data.instancia.empresa_email ?? '');
    setTopes({
      ...Object.fromEntries(data.usuarios.cupos.map((c) => [c.rol, c.tope === null ? '' : String(c.tope)])),
      portal: data.usuarios.portal.tope === null ? '' : String(data.usuarios.portal.tope),
    });
  }, []);

  const cargarDosfa = useCallback(async () => {
    const data = await api.get('/sa/2fa');
    setDosfa(data);
    return data;
  }, []);

  useEffect(() => {
    let cancelado = false;
    (async () => {
      try {
        const me = await api.get('/sa/me'); // devuelve el token CSRF de la sesión abierta
        if (cancelado) return;
        setCsrfSuperadmin(me.csrf_token);
        setUsuario(me.superadmin.usuario);
        await cargarDosfa();
        if (me.superadmin.pendiente_dosfa) {
          if (!cancelado) setPendienteDosfa(true);
          return;
        }
        await cargar();
      } catch (err) {
        if (cancelado) return;
        if (err instanceof ApiError && err.status === 401) irAlLogin();
        else setError(err instanceof ApiError ? err.message : 'No se pudo conectar con el servidor.');
      }
    })();
    return () => {
      cancelado = true;
    };
  }, [cargar, cargarDosfa, irAlLogin]);

  // Toda acción que escribe pasa por acá: una a la vez, recarga el panel y maneja la sesión vencida.
  // mensajeOk puede ser una función que arma el mensaje con lo que devolvió la acción.
  async function ejecutar(accion, mensajeOk) {
    if (guardia.current) return;
    guardia.current = true;
    setOcupado(true);
    setError(null);
    setAviso(null);
    try {
      const resultado = await accion();
      await cargar();
      setConfirmando(null);
      setAviso(typeof mensajeOk === 'function' ? mensajeOk(resultado) : mensajeOk);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) return irAlLogin();
      setError(err instanceof ApiError ? err.message : 'No se pudo completar la acción. Intentá de nuevo.');
    } finally {
      guardia.current = false;
      setOcupado(false);
    }
  }

  async function salir() {
    try {
      await api.post('/sa/logout', {});
    } catch {
      /* si la sesión ya venció, igual se sale */
    }
    setCsrfSuperadmin(null);
    irAlLogin();
  }

  // Su verificación en dos pasos cambió (desde la pantalla obligatoria o desde su pestaña).
  async function alCambiarDosfa(mensaje) {
    const estado = await cargarDosfa();
    if (pendienteDosfa && estado.metodo) {
      await cargar();
      setPendienteDosfa(false);
      setAviso('La verificación en dos pasos quedó activa.');
      return;
    }
    setAviso(mensaje);
  }

  function irAPestana(id) {
    const nuevos = new URLSearchParams(parametros);
    nuevos.set('pestana', id);
    setParametros(nuevos, { replace: true });
    setConfirmando(null);
    setError(null);
    setAviso(null);
  }

  const encabezado = (
    <header className="sa-encabezado">
      <div>
        <h1 className="sa-h1">Administración CEA</h1>
        <p className="sa-subtitulo">
          {panel ? `Versión ${panel.version} · ` : ''}Sesión de {usuario}
        </p>
      </div>
      <button type="button" className="btn" onClick={salir}>
        Cerrar sesión
      </button>
    </header>
  );

  if (pendienteDosfa && dosfa) {
    return (
      <div className="sa-page">
        {encabezado}
        {error && <div className="alert alert-danger">{error}</div>}
        <section className="card sa-card sa-card-angosta">
          <h2 className="sa-h2">Activá la verificación en dos pasos</h2>
          <p className="sa-ayuda">Es obligatoria para usar el panel. Se pide una vez por semana en cada navegador, además de la contraseña.</p>
          <ConfigurarDosfa base="/sa/2fa" estado={dosfa} onCambio={alCambiarDosfa} onSesionVencida={irAlLogin} />
        </section>
      </div>
    );
  }

  if (!panel) {
    return (
      <div className="sa-page">
        {error ? <div className="alert alert-danger">{error}</div> : <p className="sa-cargando">Cargando…</p>}
      </div>
    );
  }

  const { instancia } = panel;
  const suspendida = instancia.estado === 'suspendida';
  const estadoCuota = ESTADO_CUOTA[instancia.cuota.estado];
  // Los dos cobros pendientes (implementación y abono), del vencimiento más viejo al más nuevo.
  const pendientes = panel.cobro?.pendientes ?? [];
  const pendientePor = (concepto) => pendientes.find((p) => p.concepto === concepto) ?? null;
  const masViejo = pendientes[0] ?? null;
  const pendienteImpl = pendientePor('implementacion');
  const moduloPorId = Object.fromEntries(panel.modulos.map((m) => [m.id, m]));

  // ---- Secciones (cada una es una tarjeta a todo el ancho) ----

  const seccionEstado = (
    <section className="card sa-card sa-card-angosta" key="estado">
      <div className="sa-card-cabecera">
        <h2 className="sa-h2">Estado de la instalación</h2>
        <span className={`sa-chip ${suspendida ? 'sa-chip-alerta' : 'sa-chip-ok'}`}>{suspendida ? 'Suspendida' : 'Activa'}</span>
      </div>
      {suspendida ? (
        <>
          <dl className="sa-datos sa-datos-2">
            <div>
              <dt>Motivo</dt>
              <dd>{instancia.motivo_suspension}</dd>
            </div>
            <div>
              <dt>Suspendida desde</dt>
              <dd>{formatearFechaHora(instancia.suspendida_en)}</dd>
            </div>
          </dl>
          <p className="sa-ayuda">
            Nadie del negocio ni ningún cliente puede ingresar. Los datos se conservan.
            {instancia.suspension_por_cuota &&
              ' La suspendió el sistema por falta de pago: registrar el pago la reactiva automáticamente. Si la reactivás manualmente sin el pago, no se vuelve a suspender por este vencimiento.'}
          </p>
          {confirmando === 'reactivar' ? (
            <div className="sa-confirmar">
              <span>¿Reactivar la instalación? El negocio y sus clientes vuelven a poder ingresar.</span>
              <button
                type="button"
                className="btn btn-primary"
                disabled={ocupado}
                onClick={() =>
                  ejecutar(
                    () => api.post('/sa/reactivar', {}),
                    (r) => `Instalación reactivada.${r.avisado_a ? ` Se notificó por mail a ${r.avisado_a}.` : ''}`
                  )
                }
              >
                Reactivar instalación
              </button>
              <button type="button" className="btn" disabled={ocupado} onClick={() => setConfirmando(null)}>
                Cancelar
              </button>
            </div>
          ) : (
            <div className="sa-form-pie">
              <button type="button" className="btn btn-primary" onClick={() => setConfirmando('reactivar')}>
                Reactivar instalación
              </button>
            </div>
          )}
        </>
      ) : (
        <>
          <p className="sa-ayuda">Suspender cierra las sesiones abiertas y bloquea el ingreso del negocio y de sus clientes. No se borra ningún dato.</p>
          <div className="sa-form-fila sa-form-ancha">
            <div className="field">
              <label htmlFor="sa-motivo">Motivo de la suspensión</label>
              <input
                id="sa-motivo"
                type="text"
                maxLength={500}
                value={motivo}
                onChange={(e) => setMotivo(e.target.value)}
                disabled={ocupado}
                placeholder="Ej.: cuota impaga"
              />
            </div>
            {confirmando === 'suspender' ? (
              <div className="sa-confirmar">
                <span>¿Suspender la instalación ahora? Se cierran todas las sesiones del negocio y del portal.</span>
                <button
                  type="button"
                  className="btn btn-peligro"
                  disabled={ocupado}
                  onClick={() =>
                    ejecutar(async () => {
                      await api.post('/sa/suspender', { motivo });
                      setMotivo('');
                    }, 'Instalación suspendida.')
                  }
                >
                  Suspender instalación
                </button>
                <button type="button" className="btn" disabled={ocupado} onClick={() => setConfirmando(null)}>
                  Cancelar
                </button>
              </div>
            ) : (
              <button type="button" className="btn btn-peligro" disabled={!motivo.trim()} onClick={() => setConfirmando('suspender')}>
                Suspender
              </button>
            )}
          </div>
        </>
      )}
    </section>
  );

  const seccionPlan = (
    <section className="card sa-card" key="plan">
      <div className="sa-card-cabecera">
        <h2 className="sa-h2">Plan y módulos</h2>
      </div>
      <p className="sa-ayuda">Al cambiar de plan, los módulos que quedan afuera se ocultan; sus datos se conservan.</p>
      <div className="sa-planes-grilla">
        {panel.planes.map((p) => {
          const actual = p.id === panel.plan.id;
          const base = planIncluido(p, panel.planes);
          const propios = base ? p.modulos.filter((m) => !base.modulos.includes(m)) : p.modulos;
          const quedanAfuera = panel.plan.modulos.filter((m) => !p.modulos.includes(m));
          return (
            <div key={p.id} className={`sa-plan-tarjeta${actual ? ' sa-plan-actual' : ''}`}>
              <div className="sa-plan-cabecera">
                <span className="sa-plan-nombre">{p.nombre}</span>
                {actual && <span className="sa-chip sa-chip-ok">Plan actual</span>}
              </div>
              {base && <p className="sa-plan-base">Todo lo del {base.nombre}, más:</p>}
              {propios.map((id) => (
                <div className="sa-plan-modulo" key={id}>
                  <span className="sa-plan-modulo-nombre">{moduloPorId[id]?.nombre ?? id}</span>
                  <ul className="sa-plan-lista">
                    {(moduloPorId[id]?.detalle ?? []).map((d) => (
                      <li key={d}>{d}</li>
                    ))}
                  </ul>
                </div>
              ))}
              {!actual && (
                <div className="sa-plan-pie">
                  {confirmando === `plan:${p.id}` ? (
                    <div className="sa-confirmar">
                      <span>
                        ¿Cambiar a {p.nombre}?
                        {quedanAfuera.length > 0 && ` Se ocultan: ${quedanAfuera.map((m) => moduloPorId[m]?.nombre ?? m).join(', ')}.`}
                      </span>
                      <button
                        type="button"
                        className="btn btn-primary"
                        disabled={ocupado}
                        onClick={() => ejecutar(() => api.put('/sa/plan', { plan: p.id }), `Plan cambiado a ${p.nombre}.`)}
                      >
                        Cambiar de plan
                      </button>
                      <button type="button" className="btn" disabled={ocupado} onClick={() => setConfirmando(null)}>
                        Cancelar
                      </button>
                    </div>
                  ) : (
                    <button type="button" className="btn" disabled={ocupado} onClick={() => setConfirmando(`plan:${p.id}`)}>
                      Cambiar a {p.nombre}
                    </button>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );

  // "Enviar aviso" (2026-10-26): el aviso real, en el momento. Desde el 2026-11-09, uno por cobro
  // (`concepto`): el de la cuota pendiente de la implementación o el del abono. Solo con lo guardado:
  // si el vencimiento del abono del formulario no se guardó, el mail saldría con otra fecha que la que se ve.
  function faltaParaMandar(concepto) {
    if (!panel.correo.disponible) return 'Falta configurar el correo de CEA (variables SA_SMTP_*)';
    if (!instancia.empresa_email) return 'Cargá el email de la empresa (más abajo)';
    if (concepto === 'abono' && vence !== (instancia.cuota.vence ?? '')) return 'Guardá el vencimiento antes de enviar el aviso';
    if (!pendientePor(concepto)) return concepto === 'abono' ? 'Cargá el abono y guardá su próximo vencimiento' : 'No hay cuotas sin pagar';
    return null;
  }

  function mandarAviso(concepto) {
    ejecutar(
      async () => {
        const r = await api.post('/sa/cuota/aviso', { concepto });
        if (r.estado !== 'enviado') {
          await cargar();
          setConfirmando(null);
          throw new ApiError(
            r.error
              ? `El aviso no se envió: ${r.error}. Quedó en cola y se reintenta automáticamente (ver pestaña Correo).`
              : 'El aviso quedó en cola y se envía en unos minutos (ver pestaña Correo).',
            502
          );
        }
        return r;
      },
      (r) =>
        `Aviso ${r.concepto === 'implementacion' ? `de la cuota ${r.numero} de la implementación` : 'del abono'} del ${formatearFecha(r.vence)} enviado a ${r.enviado_a}${r.reenvio ? ' (reenvío)' : ''}.`
    );
  }

  // El botón con su confirmación (pedido del usuario, 2026-11-09: uno en Implementación y otro en Abono
  // mensual). El del abono también va en Aviso del mes; `clave` separa las confirmaciones. Va dentro del
  // pie del formulario (type="button": no lo envía).
  const botonMandarAviso = (clave, concepto) => {
    const pendiente = pendientePor(concepto);
    const falta = faltaParaMandar(concepto);
    return confirmando === clave && pendiente ? (
      <div className="sa-confirmar">
        <span>
          ¿Enviar ahora a {instancia.empresa_email} el aviso {delCobro(pendiente)} del {formatearFecha(pendiente.vence)}
          {pendiente.total !== null ? ` por ${formatearUsd(pendiente.total)}` : ''}?
        </span>
        <button type="button" className="btn btn-primary" disabled={ocupado} onClick={() => mandarAviso(concepto)}>
          Enviar aviso
        </button>
        <button type="button" className="btn" disabled={ocupado} onClick={() => setConfirmando(null)}>
          Cancelar
        </button>
      </div>
    ) : (
      <button type="button" className="btn" disabled={ocupado || Boolean(falta)} title={falta ?? undefined} onClick={() => setConfirmando(clave)}>
        {concepto === 'implementacion' ? 'Enviar aviso de la cuota' : 'Enviar aviso del abono'}
      </button>
    );
  };

  // Aviso del mes: el vencimiento del abono, la suspensión automática y el desglose en dólares del aviso
  // del abono (2026-10-21; el importe fijo en pesos ya no se usa). Desde el 2026-11-09 la cuota de la
  // implementación se avisa y se paga aparte: acá solo se nombra. A la izquierda el desglose; a la
  // derecha, vencimiento y suspensión.
  const seccionCuota = (
    <section className="card sa-card" key="cuota">
      <div className="sa-card-cabecera">
        <h2 className="sa-h2">Aviso del mes</h2>
        <span className={`sa-chip ${estadoCuota.clase}`}>{estadoCuota.texto}</span>
      </div>
      <p className="sa-detalle">
        {instancia.cuota.vence ? `El abono vence el ${formatearFecha(instancia.cuota.vence)} · ${textoDias(instancia.cuota)}. ` : ''}
        {textoSuspension(instancia)}
      </p>
      <div className="sa-aviso-grilla">
        <div className="sa-desglose">
          <TablaAviso aviso={panel.cobro.aviso} />
          <LineaCotizacion cotizacion={panel.cotizacion} />
          {pendienteImpl && (
            <p className="sa-ayuda">
              Aparte del abono: {nombreDelCobro(pendienteImpl)}, {pendienteImpl.dias_restantes < 0 ? 'venció' : 'vence'} el{' '}
              {formatearFecha(pendienteImpl.vence)} ({formatearUsd(pendienteImpl.total)}). Tiene su propio aviso y su propio pago.
            </p>
          )}
        </div>
        <form
          className="sa-aviso-form"
          onSubmit={(e) => {
            e.preventDefault();
            ejecutar(
              () =>
                api.put('/sa/cuota', {
                  vence: vence || null,
                  aviso_dias: Number(avisoDias),
                  suspender_dias: suspenderDias === '' ? null : Number(suspenderDias),
                  aviso_suspension_dias: avisoSuspension === '' ? 0 : Number(avisoSuspension),
                }),
              (r) => `Vencimiento y suspensión guardados.${textoVencimientoMovido(r.vencimiento_movido)}`
            );
          }}
        >
          <h3 className="sa-h3">Vencimiento y suspensión</h3>
          <div className="sa-campos sa-campos-2">
            <div className="field">
              <label htmlFor="sa-vence">Próximo vencimiento del abono</label>
              <input id="sa-vence" type="date" value={vence} onChange={(e) => setVence(e.target.value)} disabled={ocupado} />
            </div>
            <div className="field">
              <label htmlFor="sa-aviso">Aviso previo (días antes)</label>
              <input
                id="sa-aviso"
                type="number"
                min="0"
                max="365"
                step="1"
                value={avisoDias}
                onChange={(e) => setAvisoDias(e.target.value)}
                disabled={ocupado}
                required
              />
            </div>
            <div className="field">
              <label htmlFor="sa-suspender">Suspender a los (días de atraso)</label>
              <input
                id="sa-suspender"
                type="number"
                min="1"
                max="365"
                step="1"
                value={suspenderDias}
                onChange={(e) => setSuspenderDias(e.target.value)}
                disabled={ocupado}
                placeholder="Sin suspensión"
              />
            </div>
            <div className="field">
              <label htmlFor="sa-aviso-suspension">Aviso de suspensión (días antes)</label>
              <input
                id="sa-aviso-suspension"
                type="number"
                min="0"
                max="364"
                step="1"
                value={avisoSuspension}
                onChange={(e) => setAvisoSuspension(e.target.value)}
                disabled={ocupado || suspenderDias === ''}
              />
            </div>
          </div>
          <div className="sa-form-pie">
            <button type="submit" className="btn btn-primary" disabled={ocupado}>
              Guardar cambios
            </button>
            {botonMandarAviso('aviso', 'abono')}
          </div>
        </form>
      </div>
      <details className="sa-como">
        <summary>Cómo funcionan los avisos</summary>
        <ul>
          <li>
            La implementación y el abono se avisan por separado: cada cuota de la implementación en su fecha, y el abono (desde su primer
            vencimiento, con las modificaciones con costo) en el próximo vencimiento del abono. Cada aviso va en dólares, con su equivalente en
            pesos al dólar blue venta del día si hay cotización, y con los datos para pagar por Mercado Pago.
          </li>
          <li>
            Con «Suspender a los … días», la instalación se suspende automáticamente esa cantidad de días después del vencimiento sin pagar más
            viejo (de la implementación o del abono), y se avisa por mail antes (con el aviso de suspensión) y al suspenderse. Vacío: no se
            suspende automáticamente.
          </li>
          <li>
            Los avisos salen solos en la revisión de cada hora, de 10 a 20 (hora argentina); la suspensión automática, también. «Enviar aviso del abono» y «Enviar aviso de la cuota» (en Implementación) lo
            envían en el momento; si esa etapa ya se avisó, se reenvía.
          </li>
        </ul>
      </details>
    </section>
  );

  const seccionImplementacion = (
    <SeccionImplementacion
      key="implementacion"
      implementacion={panel.cobro.implementacion}
      ocupado={ocupado}
      ejecutar={ejecutar}
      accionAviso={panel.cobro.implementacion ? botonMandarAviso('aviso-implementacion', 'implementacion') : null}
    />
  );

  const seccionAbono = (
    <SeccionAbono
      key="abono"
      abono={panel.cobro.abono}
      ocupado={ocupado}
      ejecutar={ejecutar}
      accionAviso={panel.cobro.abono ? botonMandarAviso('aviso-abono', 'abono') : null}
    />
  );

  const seccionModificaciones = (
    <SeccionModificaciones
      key="modificaciones"
      modificaciones={panel.cobro.modificaciones}
      hayVencimiento={Boolean(instancia.cuota.vence)}
      ocupado={ocupado}
      ejecutar={ejecutar}
    />
  );

  const seccionPagos = (
    <SuperadminPagos
      key="pagos"
      pagos={panel.pagos}
      pendientes={pendientes}
      cotizacion={panel.cotizacion ?? null}
      ocupado={ocupado}
      ejecutar={ejecutar}
    />
  );

  const seccionAvisos = (
    <section className="card sa-card" key="avisos">
      <div className="sa-card-cabecera">
        <h2 className="sa-h2">Avisos de cuota por mail</h2>
        <span className={`sa-chip ${panel.correo.disponible ? 'sa-chip-ok' : 'sa-chip-aviso'}`}>
          {panel.correo.disponible ? 'Correo de CEA configurado' : 'Correo de CEA sin configurar'}
        </span>
      </div>
      <p className="sa-ayuda">
        {panel.correo.disponible
          ? 'Se envía un mail a la empresa en cada etapa (uno por etapa): al entrar en el período de aviso, el día del vencimiento, con la cuota vencida, antes de la suspensión automática, al suspenderse y al reactivarse.'
          : 'Faltan las variables SA_SMTP_* en el servidor: hasta configurarlas no se envía ningún mail.'}
      </p>
      <form
        className="sa-form-fila"
        onSubmit={(e) => {
          e.preventDefault();
          ejecutar(() => api.put('/sa/empresa-email', { email: emailEmpresa }), 'Email guardado.');
        }}
      >
        <div className="field">
          <label htmlFor="sa-email-empresa">Email de la empresa</label>
          <input
            id="sa-email-empresa"
            type="email"
            maxLength={200}
            value={emailEmpresa}
            onChange={(e) => setEmailEmpresa(e.target.value)}
            disabled={ocupado}
            placeholder="empresa@ejemplo.com"
          />
        </div>
        <button type="submit" className="btn btn-primary" disabled={ocupado}>
          Guardar email
        </button>
        <button
          type="button"
          className="btn"
          disabled={ocupado || !panel.correo.disponible || !instancia.empresa_email || emailEmpresa.trim() !== instancia.empresa_email}
          title={emailEmpresa.trim() !== (instancia.empresa_email ?? '') ? 'Guardá el email antes de probar' : undefined}
          onClick={() =>
            ejecutar(async () => {
              const r = await api.post('/sa/correo-prueba', {});
              return r;
            }, (r) => `Mail de prueba enviado a ${r.enviado_a}.`)
          }
        >
          Enviar mail de prueba
        </button>
      </form>
      {panel.correo.avisos.length > 0 && (
        <div className="sa-tabla-scroll">
          <table className="sa-tabla sa-tabla-avisos">
            <thead>
              <tr>
                <th>Fecha de envío</th>
                <th>Cobro</th>
                <th>Etapa</th>
                <th>Vencimiento</th>
                <th>Destinatario</th>
              </tr>
            </thead>
            <tbody>
              {panel.correo.avisos.map((a) => (
                <tr key={`${a.concepto}-${a.tipo}-${a.cuota_vence}`}>
                  <td>{formatearFechaHora(a.enviado_en)}</td>
                  <td>{ETIQUETA_COBRO[a.concepto] ?? a.concepto}</td>
                  <td>{ETIQUETA_AVISO[a.tipo] ?? a.tipo}</td>
                  <td>{formatearFecha(a.cuota_vence)}</td>
                  <td className="sa-quiebre">{a.destinatario}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );

  const seccionTopes = (
    <section className="card sa-card" key="topes">
      <div className="sa-card-cabecera">
        <h2 className="sa-h2">Topes de usuarios</h2>
        <span className={`sa-chip ${panel.usuarios.correo_empresa ? 'sa-chip-ok' : 'sa-chip-alerta'}`}>
          {panel.usuarios.correo_empresa ? 'Correo de la empresa configurado' : 'Correo de la empresa sin configurar'}
        </span>
      </div>
      <p className="sa-ayuda">
        Cantidad máxima de usuarios por rol y de clientes con acceso al portal. Los Administradores los da de alta CEA (abajo); el resto, el
        Administrador del negocio. Un tope vacío no permite ninguno.
        {!panel.usuarios.correo_empresa &&
          ' Sin el correo de la empresa (variables SMTP_*) el sistema funciona igual, pero la verificación del email de los empleados queda en pausa (detalle en la pestaña Correo).'}
      </p>
      <form
        className="sa-aviso-form"
        onSubmit={(e) => {
          e.preventDefault();
          ejecutar(() => api.put('/sa/cupos', topes), 'Topes guardados.');
        }}
      >
        <div className="sa-campos sa-campos-4">
          {panel.usuarios.cupos.map((c) => (
            <div className="field" key={c.rol}>
              <label htmlFor={`sa-tope-${c.rol}`}>{ETIQUETA_ROL[c.rol]}</label>
              <input
                id={`sa-tope-${c.rol}`}
                type="number"
                min="0"
                max="999"
                step="1"
                value={topes[c.rol] ?? ''}
                onChange={(e) => setTopes({ ...topes, [c.rol]: e.target.value })}
                disabled={ocupado}
              />
              <span className="sa-campo-nota">En uso: {c.usados}</span>
            </div>
          ))}
          <div className="field">
            <label htmlFor="sa-tope-portal">Clientes con portal</label>
            <input
              id="sa-tope-portal"
              type="number"
              min="0"
              max="99999"
              step="1"
              value={topes.portal ?? ''}
              onChange={(e) => setTopes({ ...topes, portal: e.target.value })}
              disabled={ocupado}
            />
            <span className="sa-campo-nota">En uso: {panel.usuarios.portal.usados}</span>
          </div>
        </div>
        <div className="sa-form-pie">
          <button type="submit" className="btn btn-primary" disabled={ocupado}>
            Guardar topes
          </button>
        </div>
      </form>
    </section>
  );

  const seccionAdmins = (
    <SuperadminAdmins
      key="admins"
      administradores={panel.administradores}
      cupo={panel.usuarios.cupos.find((c) => c.rol === 'admin')}
      correoEmpresa={panel.usuarios.correo_empresa}
      ocupado={ocupado}
      ejecutar={ejecutar}
    />
  );

  const seccionCorreo = <SuperadminCorreo key="correo" usuario={usuario} irAlLogin={irAlLogin} />;

  const seccionCopias = <SuperadminCopias key="copias" irAlLogin={irAlLogin} />;

  const seccionSeguridad = <SuperadminSeguridad key="seguridad" irAlLogin={irAlLogin} />;

  const seccionRegistro = <SuperadminRegistro key="registro" irAlLogin={irAlLogin} />;

  const seccionVerificacion = dosfa && (
    <section className="card sa-card sa-card-angosta" key="verificacion">
      <div className="sa-card-cabecera">
        <h2 className="sa-h2">Verificación en dos pasos</h2>
      </div>
      <ConfigurarDosfa key={dosfa.metodo ?? 'sin-metodo'} base="/sa/2fa" estado={dosfa} onCambio={alCambiarDosfa} onSesionVencida={irAlLogin} />
    </section>
  );

  const CONTENIDO = {
    estado: [seccionEstado],
    plan: [seccionPlan],
    cuota: [seccionCuota, seccionImplementacion, seccionAbono, seccionModificaciones, seccionPagos, seccionAvisos],
    usuarios: [seccionTopes, seccionAdmins],
    correo: [seccionCorreo],
    copias: [seccionCopias],
    seguridad: [seccionSeguridad],
    registro: [seccionRegistro],
    verificacion: [seccionVerificacion],
  };

  return (
    <div className="sa-page">
      {encabezado}

      {/* Franja fija: lo que importa de un vistazo, en cualquier pestaña */}
      <div className="sa-resumen">
        <div className="sa-resumen-item">
          <span className="sa-resumen-label">Instalación</span>
          <span className="sa-resumen-valor">
            <span className={`sa-punto${suspendida ? ' sa-punto-alerta' : ''}`} aria-hidden="true" />
            {suspendida ? 'Suspendida' : 'Activa'}
          </span>
          <span className="sa-resumen-meta">{suspendida ? `Desde el ${formatearFechaHora(instancia.suspendida_en)}` : `Versión ${panel.version}`}</span>
        </div>
        <div className="sa-resumen-item">
          <span className="sa-resumen-label">Plan</span>
          <span className="sa-resumen-valor">{panel.plan.nombre}</span>
          <span className="sa-resumen-meta">
            {panel.plan.modulos.length} módulo{panel.plan.modulos.length === 1 ? '' : 's'}
          </span>
        </div>
        {/* El vencimiento sin pagar más viejo, de la implementación o del abono (2026-11-09) */}
        <div className="sa-resumen-item">
          <span className="sa-resumen-label">Próximo vencimiento</span>
          <span className="sa-resumen-valor">{masViejo ? formatearFecha(masViejo.vence) : '—'}</span>
          <span className="sa-resumen-meta">
            <span className={`sa-chip ${ESTADO_CUOTA[masViejo?.estado ?? 'sin_definir'].clase}`}>{ESTADO_CUOTA[masViejo?.estado ?? 'sin_definir'].corto}</span>
            {masViejo && textoDias(masViejo) && <span>{textoDias(masViejo)}</span>}
          </span>
        </div>
        <div className="sa-resumen-item">
          <span className="sa-resumen-label">Próximo aviso</span>
          <span className="sa-resumen-valor">{masViejo?.total !== null && masViejo?.total !== undefined ? formatearUsd(masViejo.total) : '—'}</span>
          <span className="sa-resumen-meta">
            {masViejo
              ? masViejo.aviso.implementacion
                ? `Implementación cuota ${masViejo.aviso.implementacion.numero} de ${masViejo.aviso.implementacion.de}`
                : `Abono del ${formatearFecha(masViejo.vence)}`
              : 'Sin desglose cargado'}
          </span>
        </div>
      </div>

      {error && <div className="alert alert-danger">{error}</div>}
      {aviso && <div className="alert alert-exito">{aviso}</div>}

      <nav className="sa-pestanas" role="tablist" aria-label="Secciones del panel">
        {PESTANAS.map((p) => (
          <button
            key={p.id}
            type="button"
            role="tab"
            aria-selected={pestana === p.id}
            className={`sa-pestana${pestana === p.id ? ' sa-pestana-activa' : ''}`}
            onClick={() => irAPestana(p.id)}
          >
            {p.nombre}
          </button>
        ))}
      </nav>
      <div className="sa-contenido" role="tabpanel">
        {CONTENIDO[pestana]}
      </div>
    </div>
  );
}
