*-----------------------------------------------------------------------------------------
* Banco de pruebas del rename nivel 2: una familia con override, accesores y usos.
*-----------------------------------------------------------------------------------------
define class Motor as Custom

	nPotencia = 0
	cEstado = "parado"

	procedure Arrancar( tnVueltas as Number ) as Logical
		this.cEstado = "en marcha"
		return this.nPotencia > 0
	endproc

	procedure nPotencia_Access as Number
		return this.nPotencia
	endproc

	procedure nPotencia_Assign( tnValor as Number ) as Void
		this.nPotencia = m.tnValor
	endproc

enddefine

define class MotorDiesel as Motor

	procedure Arrancar( tnVueltas as Number ) as Logical
		local llOk as Logical
		llOk = dodefault( m.tnVueltas )
		this.nPotencia = this.nPotencia + 1
		return m.llOk
	endproc

	procedure Informe() as String
		with this
			return transform( .nPotencia ) + " " + .cEstado
		endwith
	endproc

enddefine
