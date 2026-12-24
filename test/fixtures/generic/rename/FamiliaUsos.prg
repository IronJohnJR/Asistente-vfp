*-----------------------------------------------------------------------------------------
* Usos de la familia: tipados, heuristicos y por nombre dentro de un string.
*-----------------------------------------------------------------------------------------
define class Banco as Custom

	procedure Probar() as Void
		local loMotor as Motor
		local loDiesel as MotorDiesel
		loMotor = createobject( "Motor" )
		loDiesel = createobject( "MotorDiesel" )
		loMotor.Arrancar( 1 )
		loDiesel.Arrancar( 2 )
		? loMotor.nPotencia
	endproc

	procedure PorNombre( toMotor ) as Void
		toMotor.Arrancar( 3 )
		if pemstatus( m.toMotor, "Arrancar", 5 )
			? "el metodo Arrancar no esta"
		endif
	endproc

enddefine
