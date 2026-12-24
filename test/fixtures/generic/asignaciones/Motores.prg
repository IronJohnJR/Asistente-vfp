*-----------------------------------------------------------------------------------------
define class Motor as Custom

	NOTE	Motor de prueba para la inferencia por asignacion.
	function Arrancar( tnVueltas as Integer ) as Boolean
		return .t.
	endfunc

enddefine

*-----------------------------------------------------------------------------------------
define class MotorElectrico as Motor of Motores.prg

	function Cargar() as Void
	endfunc

enddefine

*-----------------------------------------------------------------------------------------
define class Chasis as Custom

	oMotor = null
	oCiclo = null

	function Init() as Void
		&& La propiedad se crea una sola vez, en la base: lo normal en VFP.
		this.oMotor = createobject( "Motor" )
	endfunc

	function Ciclar() as Void
		this.oCiclo = this.oCiclo
	endfunc

enddefine
