*-----------------------------------------------------------------------------------------
* Subclase en otro archivo: sirve para probar que un archivo de solo lectura no se toca.
*-----------------------------------------------------------------------------------------
define class MotorElectrico as Motor

	nPotencia = 10

	procedure Arrancar( tnVueltas as Number ) as Logical
		this.cEstado = "silencioso"
		return .t.
	endproc

enddefine
