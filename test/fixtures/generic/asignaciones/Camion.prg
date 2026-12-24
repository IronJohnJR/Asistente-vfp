*-----------------------------------------------------------------------------------------
define class Camion as Chasis of Motores.prg

	oRepuesto = null

	function Usar() as Void
		local loMotor, loDeclarado as Motor of Motores.prg
		loMotor = createobject( "Motor" )
		loDeclarado = createobject( "MotorElectrico" )

		this.oMotor.Arrancar( 1 )
		loMotor.Arrancar( 1 )
		loDeclarado.Cargar()

		with this
			.oRepuesto = newobject( "MotorElectrico", "Motores.prg" )
		endwith
	endfunc

	function Encadenar() as Void
		local loM
		loM = this.Fabricar()
		loM.Arrancar( 2 )
	endfunc

	function Fabricar() as Motor of Motores.prg
		return createobject( "Motor" )
	endfunc

	function Externa() as Void
		local loHoja
		loHoja = createobject( "Hoja.Aplicacion" )
		loHoja.Abrir()
	endfunc

	function PorFabrica() as Void
		local loPieza
		loPieza = CrearPieza( "Motor" )
		loPieza.Arrancar( 3 )
	endfunc

enddefine
