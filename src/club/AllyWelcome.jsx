import React from 'react';

export default function AllyWelcome() {
    return <div className="hc-item">
        <h3>Cómo atender un beneficio</h3>
        <ol className="hc-guide">
            <li>Selecciona la sede del comercio en el portal de aliados.</li>
            <li>Solicita al conductor el código de seis dígitos que genera en Higo Club.</li>
            <li>Pulsa Verificar código y revisa el beneficio y el monto que corresponde cobrar.</li>
            <li>Confirma la entrega únicamente después de prestar el servicio. Consulta el comprobante en el historial.</li>
        </ol>
        <p>Cada operador usa su propia cuenta. Si no aparece tu sede o convenio, contacta al administrador de Higo.</p>
    </div>;
}
